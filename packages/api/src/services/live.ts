import type { HubEta, HubVehiclePosition } from "../hub/types.js";
import { AppError, badRequest, conflict, notFound } from "../lib/errors.js";
import { cmp, cmpLineNumber } from "../lib/text.js";
import { addDays, epochToLisbonIso, epochToLisbonTime, lisbonNow, lisbonToEpoch, serviceTimeToEpoch } from "../lib/time.js";
import { dateToInt } from "./departures.js";
import { type GtfsStore, type GtfsTrip, runsOn, standsIn, type Timetable } from "./gtfs.js";
import { type NetworkIndex, resolveLineId } from "./network-index.js";
import type { NetworkService } from "./network.js";
import { type EtaSnapshot, etaKey, type EtaStore, qualifyVehicleId, TRIP_ID_RE, type VehicleStore } from "./realtime.js";

const intToDate = (n: number) => `${String(n).slice(0, 4)}-${String(n).slice(4, 6)}-${String(n).slice(6, 8)}`;

export type StopStatus = "passed" | "next" | "upcoming";

export interface StopRef {
  /** Pole id ("prg:…"). */
  id: string;
  /** Null when the hub's stop list does not have this pole. */
  name: string | null;
  /** The hub's record of this pole for the vehicle's lot, from (agency, pole); null if there is none. */
  hubStopId?: string | null;
}

export interface LiveVehicle {
  vehicleId: string;
  lot: string | null;
  line: string | null;
  tripId: string | null;
  direction: number | null;
  headsign: string | null;
  serviceDate: string;
  latitude: number;
  longitude: number;
  bearing: number | null;
  speedKmh: number | null;
  /** When the vehicle reported this fix. */
  fixAt: string;
  fixAgeSeconds: number;
  /**
   * The stop the position feed reports, usually the last one passed (not the next one; see nextStop).
   * Null when the pole is not in the hub's stop list.
   */
  reportedStop: StopRef | null;
  /** First stop of its trip with a reliable live ETA from now on. */
  nextStop: {
    sequence: number;
    stop: StopRef;
    scheduledTime: string | null;
    estimatedTime: string;
    estimated: string;
    delayMinutes: number | null;
  } | null;
}

export interface TripStop {
  sequence: number;
  stopId: string;
  name: string | null;
  municipality: string | null;
  scheduledTime: string;
  scheduled: string;
  estimatedTime: string | null;
  estimated: string | null;
  delayMinutes: number | null;
  /** Null when there is no live data to derive it from (statusSource "none"). */
  status: StopStatus | null;
}

export interface TripDetail {
  tripId: string;
  line: string;
  lineName: string | null;
  lot: string;
  headsign: string;
  direction: number;
  patternId: string;
  serviceDate: string;
  /** Only when the trip's timetable had ended by then and stands in for one not published yet. */
  timetable?: { confirmed: false };
  /** Whether live data applies to this run (today's service, or last night's still running). */
  live: boolean;
  realtimeError?: string;
  /** Vehicles reporting positions on this trip (usually one; the hub sometimes has two). */
  vehicles: LiveVehicle[];
  /** Vehicle the hub assigned in its ETAs, when they all name the same one. */
  assignedVehicleId: string | null;
  /** If the assigned vehicle is currently reporting another trip (still finishing a previous run). */
  assignedVehicleCurrentTripId: string | null;
  statusSource: "eta" | "none";
  stops: TripStop[];
  /** Live ETAs of this trip discarded as unreliable (flat prediction). */
  unreliableEtasIgnored: number;
}

export interface VehicleList {
  vehicles: LiveVehicle[];
  /** Positions whose stop is not a pole in the hub's stop list (reportedStop null). */
  unknownStops: number;
}

/** Exact (trip, sequence, same pole) ETA lookup, as in get_departures. */
function etaFor(index: NetworkIndex, snapshot: EtaSnapshot | null, tripId: string, sequence: number, poleId: string): HubEta | undefined {
  const e = snapshot?.byKey.get(etaKey(tripId, sequence));
  return e && index.hubStopToStop.get(e.stop_id) === poleId ? e : undefined;
}

function stopRef(index: NetworkIndex, poleId: string, agencyId?: string): StopRef {
  const s = index.stopById.get(poleId);
  const ref: StopRef = { id: poleId, name: s?.name ?? null };
  if (agencyId !== undefined) ref.hubStopId = index.agencyLegacyToHubStop.get(`${agencyId}|${poleId}`) ?? null;
  return ref;
}

export class LiveService {
  constructor(
    private readonly network: NetworkService,
    private readonly gtfs: GtfsStore,
    private readonly etas: EtaStore,
    private readonly vehiclesStore: VehicleStore,
  ) {}

  /**
   * One trip, stop by stop.
   *
   * Service date: the given date (default today) if the trip runs that day; otherwise the day before, only if the
   * trip ran then and continues past midnight (times >= 24:00) into the given date. Anything else is 404.
   *
   * Stop status (deterministic): if the trip has reliable live ETAs from now on, the smallest such sequence is
   * "next", lower sequences "passed", higher "upcoming" (statusSource "eta"). Otherwise status is null
   * (statusSource "none"). The position feed's stop is not used: it trails the bus by 1–2 stops, inconsistently.
   * No inference from the clock.
   */
  async trip(tripId: string, dateInput: string, now: number): Promise<TripDetail> {
    if (!TRIP_ID_RE.test(tripId)) {
      throw badRequest("INVALID_TRIP_ID", `"${tripId}" is not a trip id. Use a tripId from get_departures or get_vehicles, e.g. "[6SZUY][KJTOU]A-U:5001:0:1:0755".`);
    }
    const [index, t] = await Promise.all([this.network.get(), this.gtfs.get()]);
    const trip = t.trips.get(tripId);
    if (!trip) throw notFound("TRIP_NOT_FOUND", `Trip ${tripId} is not in the published timetable.`);
    const serviceDate = resolveServiceDate(t, trip, dateInput);

    const today = lisbonNow(now).date;
    const last = trip.stopTimes[trip.stopTimes.length - 1];
    const live =
      serviceDate === today ||
      (serviceDate === addDays(today, -1) && !!last && serviceTimeToEpoch(serviceDate, last.time) >= lisbonToEpoch(today, "00:00"));

    let snapshot: EtaSnapshot | null = null;
    let positions: HubVehiclePosition[] = [];
    let realtimeError: string | undefined;
    if (live) {
      try {
        [snapshot, positions] = await Promise.all([this.etas.snapshot(), this.vehiclesStore.positions()]);
      } catch (err) {
        realtimeError = `Live data unavailable: ${err instanceof Error ? err.message : String(err)}`;
      }
    }

    const day = dateToInt(serviceDate);
    const onTrip = positions.filter((p) => p.trip_id === tripId && p.operational_date === day);
    const vehicles = onTrip.map((p) => this.describe(index, t, snapshot, p, now)).sort((a, b) => cmp(a.vehicleId, b.vehicleId));

    // Assigned vehicle from the ETAs (all rows must agree).
    const etaRows = snapshot?.byTrip.get(tripId) ?? [];
    const fleet = [...new Set(etaRows.map((e) => e.vehicle_id))];
    const assignedVehicleId = fleet.length === 1 ? qualifyVehicleId(tripId, fleet[0]!) : null;
    const assignedPos = assignedVehicleId ? positions.filter((p) => p.vehicle_id === assignedVehicleId) : [];
    const assignedVehicleCurrentTripId =
      assignedPos.length === 1 && assignedPos[0]!.trip_id && assignedPos[0]!.trip_id !== tripId ? assignedPos[0]!.trip_id : null;

    let unreliable = 0;
    const rows = trip.stopTimes.map((st) => {
      const eta = etaFor(index, snapshot, tripId, st.sequence, st.stopId);
      if (!eta && snapshot?.unreliable.has(etaKey(tripId, st.sequence))) unreliable++;
      const at = serviceTimeToEpoch(serviceDate, st.time);
      const s = index.stopById.get(st.stopId);
      return { st, eta, at, s };
    });

    let statusSource: TripDetail["statusSource"] = "none";
    let nextSeq: number | null = null;
    const future = rows.filter((r) => r.eta && r.eta.eta_at >= now).map((r) => r.st.sequence);
    if (future.length) {
      nextSeq = Math.min(...future);
      statusSource = "eta";
    }

    const line = index.lineByNumber.get(trip.line);
    return {
      tripId,
      line: trip.line,
      lineName: line?.name ?? null,
      lot: trip.lot,
      headsign: trip.headsign,
      direction: trip.direction,
      patternId: trip.patternId,
      serviceDate,
      ...(standsIn(t, trip, day) ? { timetable: { confirmed: false as const } } : {}),
      live,
      ...(realtimeError ? { realtimeError } : {}),
      vehicles,
      assignedVehicleId,
      assignedVehicleCurrentTripId,
      statusSource,
      unreliableEtasIgnored: unreliable,
      stops: rows.map(({ st, eta, at, s }) => ({
        sequence: st.sequence,
        stopId: st.stopId,
        name: s?.name ?? null,
        municipality: s?.municipality ?? null,
        scheduledTime: epochToLisbonTime(at),
        scheduled: epochToLisbonIso(at),
        estimatedTime: eta ? epochToLisbonTime(eta.eta_at) : null,
        estimated: eta ? epochToLisbonIso(eta.eta_at) : null,
        delayMinutes: eta ? Math.round((eta.eta_at - at) / 60_000) : null,
        status: nextSeq === null ? null : st.sequence < nextSeq ? "passed" : st.sequence === nextSeq ? "next" : "upcoming",
      })),
    };
  }

  /** Live vehicles by line or vehicle id (one is required). */
  async vehicles(opts: { line?: string; vehicleId?: string }, now: number): Promise<VehicleList> {
    if (!opts.line && !opts.vehicleId) throw badRequest("MISSING_FILTER", "Pass a line or a vehicleId.");
    const [index, t] = await Promise.all([this.network.get(), this.gtfs.get()]);
    const line = opts.line ? vehicleLine(index, t, opts.line) : undefined;
    const [snapshot, positions] = await Promise.all([this.etas.snapshot(), this.vehiclesStore.positions()]);

    let selected = positions;
    if (opts.vehicleId) {
      const v = opts.vehicleId.trim();
      if (v.startsWith("[")) selected = selected.filter((p) => p.vehicle_id === v);
      else {
        selected = selected.filter((p) => p.vehicle_id.endsWith(`]${v}`));
        const ids = [...new Set(selected.map((p) => p.vehicle_id))].sort(cmp);
        if (ids.length > 1) throw conflict("VEHICLE_AMBIGUOUS", `Fleet number ${v} exists in several lots; pass the full id.`, { candidates: ids });
      }
    }
    if (line) selected = selected.filter((p) => p.route_short_name === line.number && p.agency_id === line.agencyId);

    const vehicles = selected
      .map((p) => this.describe(index, t, snapshot, p, now))
      .sort(
        (a, b) =>
          cmpLineNumber(a.line ?? "", b.line ?? "") ||
          (a.direction ?? -1) - (b.direction ?? -1) ||
          cmp(a.tripId ?? "", b.tripId ?? "") ||
          cmp(a.vehicleId, b.vehicleId),
      );
    return { vehicles, unknownStops: selected.filter((p) => p.stop_id && !index.stopById.has(p.stop_id)).length };
  }

  private describe(index: NetworkIndex, t: Timetable, snapshot: EtaSnapshot | null, p: HubVehiclePosition, now: number): LiveVehicle {
    const trip: GtfsTrip | undefined = p.trip_id ? t.trips.get(p.trip_id) : undefined;
    const serviceDate = intToDate(p.operational_date);
    const runs = trip ? runsOn(t, trip, p.operational_date) : false;

    // Next stop: smallest sequence of the trip with a reliable ETA from now on (same-pole check against the timetable).
    let nextStop: LiveVehicle["nextStop"] = null;
    if (trip && snapshot) {
      for (const st of trip.stopTimes) {
        const eta = etaFor(index, snapshot, trip.id, st.sequence, st.stopId);
        if (!eta || eta.eta_at < now) continue;
        const at = runs ? serviceTimeToEpoch(serviceDate, st.time) : null;
        nextStop = {
          sequence: st.sequence,
          stop: stopRef(index, st.stopId, p.agency_id),
          scheduledTime: at === null ? null : epochToLisbonTime(at),
          estimatedTime: epochToLisbonTime(eta.eta_at),
          estimated: epochToLisbonIso(eta.eta_at),
          delayMinutes: at === null ? null : Math.round((eta.eta_at - at) / 60_000),
        };
        break;
      }
    }
    const pole = p.stop_id && index.stopById.has(p.stop_id) ? p.stop_id : null;
    return {
      vehicleId: p.vehicle_id,
      lot: index.lotByAgency.get(p.agency_id) ?? null,
      line: trip?.line ?? p.route_short_name ?? null,
      tripId: p.trip_id,
      direction: trip ? trip.direction : p.direction_id !== null && p.direction_id !== "" ? Number(p.direction_id) : null,
      headsign: trip?.headsign ?? null,
      serviceDate,
      latitude: p.latitude,
      longitude: p.longitude,
      bearing: p.bearing,
      speedKmh: p.speed,
      fixAt: epochToLisbonIso(p.created_at),
      fixAgeSeconds: Math.max(0, Math.round((now - p.created_at) / 1000)),
      reportedStop: pole ? stopRef(index, pole, p.agency_id) : null,
      nextStop,
    };
  }
}

/** See LiveService.trip. */
export function resolveServiceDate(t: Timetable, trip: GtfsTrip, date: string): string {
  if (runsOn(t, trip, dateToInt(date))) return date;
  const prev = addDays(date, -1);
  const last = trip.stopTimes[trip.stopTimes.length - 1];
  if (runsOn(t, trip, dateToInt(prev)) && last && last.seconds >= 24 * 3600) return prev;
  const later = [...(t.serviceDates.get(trip.serviceId) ?? [])].filter((d) => d >= dateToInt(date)).sort((a, b) => a - b)[0];
  throw notFound("TRIP_NOT_RUNNING", `Trip ${trip.id} does not run on ${date}.`, { nextServiceDate: later !== undefined ? intToDate(later) : null });
}

/**
 * The line to filter positions by. The hub's line list misses some lines that have a timetable and buses on the road (UT3's 3535 on
 * 2026-12-07), so a line number unknown to the network falls back to the timetable: exactly one agency must run it.
 */
function vehicleLine(index: NetworkIndex, t: Timetable, input: string): { number: string; agencyId: string } {
  try {
    const l = resolveLineId(index, input);
    return { number: l.id, agencyId: l.agencyId };
  } catch (err) {
    const agencies = [...new Set((t.tripsByLine.get(input.trim()) ?? []).map((trip) => trip.agencyId))];
    if (err instanceof AppError && err.code === "LINE_NOT_FOUND" && agencies.length === 1) return { number: input.trim(), agencyId: agencies[0]! };
    throw err;
  }
}
