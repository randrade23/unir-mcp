import { notFound } from "../lib/errors.js";
import { cmp, cmpLineNumber } from "../lib/text.js";
import { addDays, epochToLisbonIso, epochToLisbonTime, lisbonNow, lisbonToEpoch, serviceTimeToEpoch } from "../lib/time.js";
import { type Coverage, coverage, type GtfsStore, type GtfsTrip, runsOn, type Timetable } from "./gtfs.js";
import { type Line, type NetworkIndex, resolveLineId, resolveStopId, type Stop } from "./network-index.js";
import type { NetworkService } from "./network.js";
import { type EtaSnapshot, etaKey, type EtaStore, qualifyVehicleId } from "./realtime.js";

export const dateToInt = (date: string): number => Number(date.replaceAll("-", ""));

export type TimetableInfo = Coverage;

const allLots = (index: NetworkIndex) => [...new Set(index.lotByAgency.values())];

export interface Departure {
  line: string;
  lineName: string | null;
  lot: string | null;
  color: string | null;
  headsign: string;
  direction: number;
  patternId: string;
  tripId: string;
  serviceDate: string;
  scheduledTime: string; // "HH:mm", Lisbon
  scheduled: string; // ISO with offset
  realtime: boolean;
  estimatedTime: string | null;
  estimated: string | null;
  delayMinutes: number | null;
  vehicleId: string | null;
  /** The hub's stop record for this lot at the pole (what the hub's own endpoints use). */
  hubStopId: string | null;
  stopSequence: number;
}

export interface UnmatchedEta {
  tripId: string;
  vehicleId: string;
  hubStopId: string;
  stopSequence: number;
  estimated: string;
}

export interface DepartureBoard {
  stop: Stop;
  date: string;
  after: string;
  timetable: TimetableInfo;
  realtimeAvailable: boolean;
  realtimeError?: string;
  /** Departures whose hub ETA was discarded as unreliable (flat prediction); they show the timetable time. */
  unreliableEtasIgnored: number;
  /** Buses due here in the window that end their trip here; not listed as departures. */
  arrivalsOnly: number;
  departures: Departure[];
  truncated: boolean;
  /** Live ETAs at this stop that match no scheduled call (shown for transparency, not merged). */
  unmatchedRealtime: UnmatchedEta[];
}

export interface DepartureOptions {
  after?: string; // "HH:mm"
  line?: string;
  limit?: number;
  now?: number;
}

export interface ScheduleTrip {
  time: string; // "HH:mm" at the reference stop
  scheduled: string;
  tripId: string;
  stopSequence: number;
  endTime: string; // at the last stop
}

export interface ScheduleDirection {
  patternId: string;
  direction: number;
  headsign: string;
  stop: { id: string | null; name: string | null };
  trips: ScheduleTrip[];
}

export interface LineSchedule {
  line: Line;
  date: string;
  timetable: TimetableInfo;
  directions: ScheduleDirection[];
}

export interface Call {
  trip: GtfsTrip;
  index: number;
  serviceDate: string;
  at: number;
  isLastStop: boolean;
}

/** Scheduled calls at a pole on one service date, in a total order. */
export function callsAt(t: Timetable, stopId: string, serviceDate: string): Call[] {
  const day = dateToInt(serviceDate);
  const out: Call[] = [];
  {
    for (const { trip, index } of t.callsByStop.get(stopId) ?? []) {
      if (!runsOn(t, trip, day)) continue;
      out.push({
        trip,
        index,
        serviceDate,
        at: serviceTimeToEpoch(serviceDate, trip.stopTimes[index]!.time),
        isLastStop: index === trip.stopTimes.length - 1,
      });
    }
  }
  return out.sort((a, b) => a.at - b.at || cmpLineNumber(a.trip.line, b.trip.line) || cmp(a.trip.id, b.trip.id) || a.index - b.index);
}

/** A pattern's headsign: its single headsign, or the distinct ones joined. */
export function headsignOf(trips: GtfsTrip[]): string {
  return [...new Set(trips.map((t) => t.headsign))].sort(cmp).join(" / ");
}

export class DepartureService {
  constructor(
    private readonly network: NetworkService,
    private readonly gtfs: GtfsStore,
    private readonly etas: EtaStore,
  ) {}

  async board(stopInput: string, date: string, opts: DepartureOptions = {}): Promise<DepartureBoard> {
    const now = opts.now ?? Date.now();
    const index = await this.network.get();
    const stop = resolveStopId(index, stopInput);
    let onlyLine: Line | undefined;
    if (opts.line) {
      onlyLine = resolveLineId(index, opts.line);
      if (!stop.lines.includes(onlyLine.id)) throw lineNotAtStop(onlyLine, stop);
    }
    const t = await this.gtfs.get();
    const cover = coverage(t, dateToInt(date), allLots(index));
    const today = lisbonNow(now).date;
    const dayStart = lisbonToEpoch(date, "00:00");
    const afterEpoch = opts.after ? lisbonToEpoch(date, opts.after) : date === today ? now : dayStart;

    // This service date's calls, plus last night's calls that run past midnight into it.
    const calls = [
      ...callsAt(t, stop.id, addDays(date, -1)).filter((c) => c.at >= dayStart),
      ...callsAt(t, stop.id, date),
    ].filter((c) => !onlyLine || c.trip.line === onlyLine.id);

    // Live ETAs only exist for buses on the road now.
    const wantRealtime = date === today || (date === addDays(today, 1) && afterEpoch - now < 3 * 3600_000);
    let snapshot: EtaSnapshot | null = null;
    let realtimeError: string | undefined;
    if (wantRealtime) {
      try {
        snapshot = await this.etas.snapshot();
      } catch (err) {
        realtimeError = `Live ETAs unavailable: ${err instanceof Error ? err.message : String(err)}`;
      }
    }

    const used = new Set<string>();
    let unreliableIgnored = 0;
    let arrivalsOnly = 0;
    const departures: (Departure & { _t: number })[] = [];
    for (const c of calls) {
      const st = c.trip.stopTimes[c.index]!;
      const key = etaKey(c.trip.id, st.sequence);
      let eta = snapshot?.byKey.get(key);
      // The ETA's hub stop may be another lot's record of the same pole; it must be this pole.
      if (eta && index.hubStopToStop.get(eta.stop_id) !== stop.id) eta = undefined;
      if (eta) used.add(key);
      else if (snapshot?.unreliable.has(key)) unreliableIgnored++;
      const time = eta ? eta.eta_at : c.at;
      if (time < afterEpoch) continue;
      if (c.isLastStop) {
        arrivalsOnly++;
        continue;
      }
      const line = index.lineByNumber.get(c.trip.line);
      departures.push({
        line: c.trip.line,
        lineName: line?.name ?? null,
        lot: line?.lot ?? null,
        color: line?.color ?? null,
        headsign: c.trip.headsign,
        direction: c.trip.direction,
        patternId: c.trip.patternId,
        tripId: c.trip.id,
        serviceDate: c.serviceDate,
        scheduledTime: epochToLisbonTime(c.at),
        scheduled: epochToLisbonIso(c.at),
        realtime: !!eta,
        estimatedTime: eta ? epochToLisbonTime(eta.eta_at) : null,
        estimated: eta ? epochToLisbonIso(eta.eta_at) : null,
        delayMinutes: eta ? Math.round((eta.eta_at - c.at) / 60_000) : null,
        vehicleId: eta ? qualifyVehicleId(c.trip.id, eta.vehicle_id) : null,
        hubStopId: index.agencyLegacyToHubStop.get(`${c.trip.agencyId}|${stop.id}`) ?? null,
        stopSequence: st.sequence,
        _t: time,
      });
    }
    departures.sort((a, b) => a._t - b._t || cmpLineNumber(a.line, b.line) || cmp(a.tripId, b.tripId) || a.stopSequence - b.stopSequence);

    const unmatchedRealtime =
      onlyLine || !snapshot
        ? []
        : [...snapshot.byKey.entries()]
            .filter(([k, e]) => !used.has(k) && e.eta_at >= afterEpoch && index.hubStopToStop.get(e.stop_id) === stop.id)
            .map(([, e]) => ({ tripId: e.trip_id, vehicleId: qualifyVehicleId(e.trip_id, e.vehicle_id) ?? e.vehicle_id, hubStopId: e.stop_id, stopSequence: e.stop_sequence, estimated: epochToLisbonIso(e.eta_at) }))
            .sort((a, b) => cmp(a.estimated, b.estimated) || cmp(a.tripId, b.tripId));

    const limit = opts.limit ?? 20;
    return {
      stop,
      date,
      after: epochToLisbonIso(afterEpoch),
      timetable: cover,
      realtimeAvailable: snapshot !== null,
      ...(realtimeError ? { realtimeError } : {}),
      unreliableEtasIgnored: unreliableIgnored,
      arrivalsOnly,
      departures: departures.slice(0, limit).map(({ _t, ...d }) => d),
      truncated: departures.length > limit,
      unmatchedRealtime,
    };
  }

  async lineSchedule(lineInput: string, date: string, opts: { direction?: number; stop?: string } = {}): Promise<LineSchedule> {
    const index = await this.network.get();
    const line = resolveLineId(index, lineInput);
    const stop = opts.stop ? resolveStopId(index, opts.stop) : undefined;
    if (stop && !stop.lines.includes(line.id)) throw lineNotAtStop(line, stop);
    const t = await this.gtfs.get();
    const day = dateToInt(date);
    const cover = coverage(t, day, allLots(index));

    const byPattern = new Map<string, GtfsTrip[]>();
    for (const trip of t.tripsByLine.get(line.id) ?? []) {
      if (!runsOn(t, trip, day)) continue;
      if (opts.direction !== undefined && trip.direction !== opts.direction) continue;
      byPattern.set(trip.patternId, [...(byPattern.get(trip.patternId) ?? []), trip]);
    }

    const directions: ScheduleDirection[] = [];
    for (const [patternId, trips] of byPattern) {
      const rows: ScheduleTrip[] = [];
      let refStop: string | null = null;
      for (const trip of trips) {
        const last = trip.stopTimes[trip.stopTimes.length - 1];
        const end = last ? epochToLisbonTime(serviceTimeToEpoch(date, last.time)) : "";
        trip.stopTimes.forEach((st, i) => {
          const isRef = stop ? st.stopId === stop.id && i < trip.stopTimes.length - 1 : i === 0;
          if (!isRef) return;
          refStop ??= st.stopId;
          const at = serviceTimeToEpoch(date, st.time);
          rows.push({ time: epochToLisbonTime(at), scheduled: epochToLisbonIso(at), tripId: trip.id, stopSequence: st.sequence, endTime: end });
        });
      }
      if (rows.length === 0) continue; // this pattern does not depart from the stop
      rows.sort((a, b) => cmp(a.scheduled, b.scheduled) || cmp(a.tripId, b.tripId) || a.stopSequence - b.stopSequence);
      const pole = refStop;
      directions.push({
        patternId,
        direction: trips[0]!.direction,
        headsign: headsignOf(trips),
        stop: { id: pole, name: pole ? index.stopById.get(pole)?.name ?? null : null },
        trips: rows,
      });
    }
    directions.sort((a, b) => a.direction - b.direction || cmp(a.patternId, b.patternId));
    return { line, date, timetable: cover, directions };
  }
}

function lineNotAtStop(line: Line, stop: Stop) {
  return notFound("LINE_NOT_AT_STOP", `Line ${line.id} does not call at ${stop.id} (${stop.name}). Lines here: ${stop.lines.join(", ") || "none"}.`);
}
