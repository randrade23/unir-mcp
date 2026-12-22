import { HubApiError } from "../hub/client.js";
import { AppError, badRequest, notFound } from "../lib/errors.js";
import { haversineMeters } from "../lib/geo.js";
import { cmp } from "../lib/text.js";
import { addDays, epochToLisbonIso, epochToLisbonTime, lisbonNow, lisbonToEpoch } from "../lib/time.js";
import { dateToInt, type TimetableInfo } from "./departures.js";
import { coverage, type GtfsStore, type GtfsTrip, runsOn, type Timetable } from "./gtfs.js";
import { LEGACY_STOP_RE, type NetworkIndex, resolveStopId, type Stop } from "./network-index.js";
import type { NetworkService, Place } from "./network.js";
import type { EtaSnapshot, EtaStore } from "./realtime.js";

/**
 * Trip planning on UNIR buses, with changes, by RAPTOR (Delling, Pajor, Werneck, "Round-Based Public Transit
 * Routing", 2012) over the per-lot timetables.
 *
 * Round k finds the earliest arrival with at most k buses, so one search yields the Pareto set of
 * (arrival, number of buses). Searching again from just after each found departure gives later options.
 * Backups: the buses leaving before an option that the options hide (they arrive later), each with its best way
 * on, found by searching the gap before each option with a latest departure, split at every departure found.
 * Deterministic throughout: stops, routes and trips are indexed in id order and every tie is broken by index.
 */

export interface PlannerOptions {
  walkSpeedMps: number;
  /** Straight-line distance x this = walking distance. */
  detourFactor: number;
  /** Changing buses (at the same stop, or before walking to another) takes at least this. */
  minChangeSeconds: number;
  /** A change never waits longer than this for the next bus (no overnight "changes"). */
  maxChangeWaitSeconds: number;
  /** A change may walk to another stop up to this far (straight line). */
  transferRadiusM: number;
  /** Walk to the first / from the last stop, up to this far (straight line). */
  maxWalkM: number;
  maxTransfers: number;
  limit: number;
}

export const PLANNER_DEFAULTS: PlannerOptions = {
  walkSpeedMps: 1.2,
  detourFactor: 1.3,
  minChangeSeconds: 120,
  maxChangeWaitSeconds: 90 * 60,
  transferRadiusM: 400,
  maxWalkM: 800,
  maxTransfers: 2,
  limit: 5,
};

const MAX_SEARCHES = 10;
/** Most destinations of one planMany call. */
export const MAX_DESTINATIONS = 12;
/** Itineraries per destination when planMany is not told (plan_trip: 5). */
const MANY_DEFAULT_LIMIT = 3;
const PROVIDER = "unir";
/** RAPTOR runs spent looking for backups, at most. */
const MAX_BACKUP_SEARCHES = 40;
/** Live times are used when the search starts no earlier than this before now. */
const LIVE_GRACE_S = 10 * 60;
/** Options must leave within this long after `after`. */
const HORIZON_S = 4 * 3600;

const walkMetres = (straightM: number, o: PlannerOptions) => Math.round(straightM * o.detourFactor);
const walkSeconds = (straightM: number, o: PlannerOptions) => Math.round((straightM * o.detourFactor) / o.walkSpeedMps);

// ---------------------------------------------------------------------------------------------------------------
// Routing network for one query date

export interface RTrip {
  trip: GtfsTrip;
  serviceDate: string;
  /** Epoch seconds at each route position (= index in trip.stopTimes): what the search uses. */
  times: number[];
  /** Set when `times` carry live estimates: the timetable's times. */
  scheduled?: number[];
  /** With `scheduled`: the first position with an estimate. Earlier ones are already passed and can't be boarded. */
  liveFrom?: number;
}

export interface Route {
  stops: number[];
  /** FIFO: no trip overtakes another, so the earliest catchable trip can be found by binary search. */
  trips: RTrip[];
}

export interface RoutingNetwork {
  stopIds: string[];
  stopIndex: Map<string, number>;
  routes: Route[];
  /** stop -> [route, position], in route order */
  stopRoutes: [number, number][][];
  /** stop -> [neighbour, walk seconds, walk metres], sorted by neighbour */
  footpaths: [number, number, number][][];
}

/** Epoch seconds of a service-day time, memoised per hour; same result as serviceTimeToEpoch. */
function serviceClock(serviceDate: string): (seconds: number) => number {
  const memo = new Map<number, number>();
  return (secs) => {
    const h = Math.floor(secs / 3600);
    let base = memo.get(h);
    if (base === undefined) {
      const day = addDays(serviceDate, Math.floor(h / 24));
      base = lisbonToEpoch(day, `${String(h % 24).padStart(2, "0")}:00`) / 1000;
      memo.set(h, base);
    }
    return base + (secs - h * 3600);
  };
}

export function buildRoutingNetwork(t: Timetable, index: NetworkIndex, date: string, o: PlannerOptions = PLANNER_DEFAULTS): RoutingNetwork {
  // The day before (trips running past midnight), the day, and the day after (journeys past midnight).
  const rtrips: RTrip[] = [];
  for (const sd of [addDays(date, -1), date, addDays(date, 1)]) {
    const day = dateToInt(sd);
    const clock = serviceClock(sd);
    for (const trip of t.trips.values()) {
      if (trip.stopTimes.length < 2 || !runsOn(t, trip, day)) continue;
      rtrips.push({ trip, serviceDate: sd, times: trip.stopTimes.map((st) => clock(st.seconds)) });
    }
  }

  const stopIds = [...new Set(rtrips.flatMap((r) => r.trip.stopTimes.map((s) => s.stopId)))].sort(cmp);
  const stopIndex = new Map(stopIds.map((s, i) => [s, i]));

  // Group trips by exact stop sequence; split a group where a trip would overtake another.
  const groups = new Map<string, RTrip[]>();
  for (const r of rtrips) {
    const key = r.trip.stopTimes.map((s) => s.stopId).join(">");
    let g = groups.get(key);
    if (!g) groups.set(key, (g = []));
    g.push(r);
  }
  const routes: Route[] = [];
  for (const key of [...groups.keys()].sort(cmp)) {
    const stops = key.split(">").map((s) => stopIndex.get(s)!);
    for (const sub of splitFifo(groups.get(key)!)) routes.push({ stops, trips: sub });
  }
  return { stopIds, stopIndex, routes, stopRoutes: stopRoutesOf(stopIds.length, routes), footpaths: buildFootpaths(stopIds, index, o) };
}

/** Orders trips of one stop sequence and splits them into groups where no trip overtakes another. Deterministic. */
function splitFifo(trips: RTrip[]): RTrip[][] {
  const sorted = [...trips].sort((a, b) => a.times[0]! - b.times[0]! || cmp(a.trip.id, b.trip.id) || cmp(a.serviceDate, b.serviceDate));
  const subs: RTrip[][] = [];
  for (const r of sorted) {
    const fits = subs.find((sub) => {
      const last = sub[sub.length - 1]!;
      return r.times.every((x, i) => x >= last.times[i]!);
    });
    if (fits) fits.push(r);
    else subs.push([r]);
  }
  return subs;
}

function stopRoutesOf(nStops: number, routes: Route[]): [number, number][][] {
  const out: [number, number][][] = Array.from({ length: nStops }, () => []);
  routes.forEach((r, ri) => r.stops.forEach((s, pos) => out[s]!.push([ri, pos])));
  return out;
}

const tripInstances = new WeakMap<RoutingNetwork, Map<string, [number, number][]>>();

/**
 * The network with live times for the trips that have reliable ETAs (buses on the road), for one query.
 * - An ETA is used only at the position with its stop sequence, and only if it names the same pole.
 * - The ETA belongs to the instance (service date) of the trip whose scheduled time there is nearest (copies are 24 h apart).
 * - Positions before the first ETA are passed: set to before `now`, so nobody boards there.
 * - A position between ETAs without one keeps the last known delay. Times never decrease along the trip.
 * - Buses not on the road keep the timetable: no delay is guessed for them.
 * Routes whose trips now overtake each other are split again, as when the network was built.
 */
export function withLiveTimes(net: RoutingNetwork, snap: EtaSnapshot, index: NetworkIndex, nowS: number): { net: RoutingNetwork; liveTrips: number } {
  let instances = tripInstances.get(net);
  if (!instances) {
    instances = new Map();
    net.routes.forEach((r, ri) =>
      r.trips.forEach((t, ti) => {
        const l = instances!.get(t.trip.id);
        if (l) l.push([ri, ti]);
        else instances!.set(t.trip.id, [[ri, ti]]);
      }),
    );
    tripInstances.set(net, instances);
  }

  const changed = new Map<number, Map<number, RTrip>>();
  for (const tripId of [...snap.byTrip.keys()].sort(cmp)) {
    const inst = instances.get(tripId);
    if (!inst) continue;
    const trip = net.routes[inst[0]![0]]!.trips[inst[0]![1]]!.trip;
    const posBySeq = new Map(trip.stopTimes.map((st, i) => [st.sequence, i]));
    const live = new Map<number, number>();
    for (const e of snap.byTrip.get(tripId)!) {
      const pos = posBySeq.get(e.stop_sequence);
      if (pos !== undefined && index.hubStopToStop.get(e.stop_id) === trip.stopTimes[pos]!.stopId) live.set(pos, Math.round(e.eta_at / 1000));
    }
    if (live.size === 0) continue;
    const firstPos = Math.min(...live.keys());
    let pick: [number, number] | null = null;
    let pickDiff = 12 * 3600;
    for (const [ri, ti] of inst) {
      const d = Math.abs(net.routes[ri]!.trips[ti]!.times[firstPos]! - live.get(firstPos)!);
      if (d < pickDiff) [pick, pickDiff] = [[ri, ti], d];
    }
    if (!pick) continue;
    const rt = net.routes[pick[0]]!.trips[pick[1]]!;
    const sched = rt.times;
    const passed = Math.min(nowS - 1, live.get(firstPos)!);
    const times: number[] = [];
    let delay = 0;
    sched.forEach((x, p) => {
      let v: number;
      if (p < firstPos) v = Math.min(x, passed);
      else if (live.has(p)) {
        v = live.get(p)!;
        delay = v - x;
      } else v = x + delay;
      times.push(p > 0 ? Math.max(v, times[p - 1]!) : v);
    });
    let m = changed.get(pick[0]);
    if (!m) changed.set(pick[0], (m = new Map()));
    m.set(pick[1], { ...rt, times, scheduled: sched, liveFrom: firstPos });
  }
  if (changed.size === 0) return { net, liveTrips: 0 };

  const routes = net.routes.slice();
  const extra: Route[] = [];
  let liveTrips = 0;
  for (const ri of [...changed.keys()].sort((a, b) => a - b)) {
    const m = changed.get(ri)!;
    liveTrips += m.size;
    const base = net.routes[ri]!;
    const [head, ...rest] = splitFifo(base.trips.map((t, ti) => m.get(ti) ?? t));
    routes[ri] = { stops: base.stops, trips: head! };
    for (const sub of rest) extra.push({ stops: base.stops, trips: sub });
  }
  routes.push(...extra);
  return { net: { ...net, routes, stopRoutes: stopRoutesOf(net.stopIds.length, routes) }, liveTrips };
}

/** Walking links between stops within transferRadiusM (straight line); stops without coordinates get none. */
function buildFootpaths(stopIds: string[], index: NetworkIndex, o: PlannerOptions): [number, number, number][][] {
  const cell = 0.006; // > transferRadiusM in both axes at 41°N
  const grid = new Map<string, number[]>();
  const coords = stopIds.map((id) => index.stopById.get(id));
  coords.forEach((s, i) => {
    if (!s) return;
    const k = `${Math.floor(s.latitude / cell)}:${Math.floor(s.longitude / cell)}`;
    let g = grid.get(k);
    if (!g) grid.set(k, (g = []));
    g.push(i);
  });
  return coords.map((s, i) => {
    if (!s) return [];
    const gy = Math.floor(s.latitude / cell);
    const gx = Math.floor(s.longitude / cell);
    const out: [number, number, number][] = [];
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        for (const j of grid.get(`${gy + dy}:${gx + dx}`) ?? []) {
          if (j === i) continue;
          const other = coords[j]!;
          const d = haversineMeters(s.latitude, s.longitude, other.latitude, other.longitude);
          if (d <= o.transferRadiusM) out.push([j, walkSeconds(d, o), walkMetres(d, o)]);
        }
      }
    }
    return out.sort((a, b) => a[0] - b[0]);
  });
}

// ---------------------------------------------------------------------------------------------------------------
// RAPTOR

type Label =
  | { kind: "access"; walkS: number; walkM: number }
  | { kind: "bus"; route: number; trip: number; boardPos: number; alightPos: number }
  | { kind: "walk"; from: number; walkS: number; walkM: number };

export type RawLeg =
  | { kind: "access"; to: number; walkS: number; walkM: number }
  | { kind: "walk"; from: number; to: number; walkS: number; walkM: number }
  | { kind: "bus"; route: number; trip: number; boardPos: number; alightPos: number };

export interface RawJourney {
  buses: number;
  /** Epoch s at the destination. */
  arrival: number;
  egressStop: number;
  egressWalkS: number;
  egressWalkM: number;
  legs: RawLeg[];
}

/** stop index -> [walk seconds, walk metres] */
export type Endpoint = Map<number, [number, number]>;

/**
 * One RAPTOR query leaving at t0 (epoch s). Returns one journey per round that arrives earlier than the last.
 * With latestLeave, the first bus must be boarded by then plus the walk to its stop: the journey leaves by latestLeave.
 * Banned trips are never boarded.
 */
export function raptor(
  net: RoutingNetwork,
  origin: Endpoint,
  dest: Endpoint,
  t0: number,
  maxBuses: number,
  o: PlannerOptions = PLANNER_DEFAULTS,
  latestLeave = Infinity,
  banned: ReadonlySet<RTrip> = new Set(),
): RawJourney[] {
  return raptorMany(net, origin, [dest], t0, maxBuses, o, latestLeave, banned)[0]!;
}

/**
 * The same query to several destinations in one pass: the rounds are scanned once and each destination collects its own
 * journeys (what `raptor` would return for it alone). The search prunes only labels no destination can still use.
 */
export function raptorMany(
  net: RoutingNetwork,
  origin: Endpoint,
  dests: readonly Endpoint[],
  t0: number,
  maxBuses: number,
  o: PlannerOptions = PLANNER_DEFAULTS,
  latestLeave = Infinity,
  banned: ReadonlySet<RTrip> = new Set(),
): RawJourney[][] {
  const n = net.stopIds.length;
  const arr: Float64Array[] = [new Float64Array(n).fill(Infinity)];
  const lab: (Label | null)[][] = [new Array<Label | null>(n).fill(null)];
  const best = new Float64Array(n).fill(Infinity);
  const targets = dests.map(() => Infinity);
  /** Arrivals at or after this help no destination. */
  let target = Infinity;
  const out: RawJourney[][] = dests.map(() => []);

  let marked = new Set<number>();
  for (const [s, [ws, wm]] of [...origin].sort((a, b) => a[0] - b[0])) {
    arr[0]![s] = t0 + ws;
    best[s] = t0 + ws;
    lab[0]![s] = { kind: "access", walkS: ws, walkM: wm };
    marked.add(s);
  }

  /**
   * When one can board at s using a label from round <= k, the latest bus one may board then (a change waits at most
   * maxChangeWaitSeconds), and the walk from the origin when s is reached straight from it (else null).
   */
  const readyAt = (k: number, s: number): [number, number, number | null] => {
    for (let r = k; r >= 0; r--) {
      const l = lab[r]![s];
      if (!l) continue;
      if (l.kind === "access") return [arr[r]![s]!, latestLeave + l.walkS, l.walkS];
      const ready = arr[r]![s]! + (l.kind === "bus" ? o.minChangeSeconds : 0);
      return [ready, ready + o.maxChangeWaitSeconds, null];
    }
    return [Infinity, Infinity, null];
  };

  for (let k = 1; k <= maxBuses && marked.size > 0; k++) {
    const cur = Float64Array.from(arr[k - 1]!);
    const curLab = new Array<Label | null>(n).fill(null); // null = carried over from an earlier round
    arr.push(cur);
    lab.push(curLab);

    const queue = new Map<number, number>();
    for (const s of marked) {
      for (const [r, pos] of net.stopRoutes[s]!) {
        const q = queue.get(r);
        if (q === undefined || pos < q) queue.set(r, pos);
      }
    }

    const byBus = new Set<number>();
    for (const r of [...queue.keys()].sort((a, b) => a - b)) {
      const route = net.routes[r]!;
      let trip = -1;
      let boardPos = -1;
      /** When boarded straight from the origin: when one leaves it (bus time - walk). Else null. */
      let boardLeave: number | null = null;
      for (let pos = queue.get(r)!; pos < route.stops.length; pos++) {
        const s = route.stops[pos]!;
        if (trip >= 0) {
          const a = route.trips[trip]!.times[pos]!;
          if (a < Math.min(best[s]!, target)) {
            cur[s] = a;
            best[s] = a;
            curLab[s] = { kind: "bus", route: r, trip, boardPos, alightPos: pos };
            byBus.add(s);
          }
        }
        if (pos === route.stops.length - 1) break; // nobody boards at the last stop
        const [ready, latest, accessWalk] = readyAt(k - 1, s);
        if (ready === Infinity) continue;
        if (trip >= 0) {
          const tt = route.trips[trip]!.times[pos]!;
          // The same bus, also boardable here straight from the origin, leaving it later: wait for it here rather
          // than walk further to catch it earlier along the route.
          if (boardLeave !== null && accessWalk !== null && tt >= ready && tt <= latest && tt - accessWalk > boardLeave) {
            boardPos = pos;
            boardLeave = tt - accessWalk;
          }
          if (tt <= ready) continue; // can't catch anything earlier here
        }
        let lo = 0;
        let hi = route.trips.length;
        while (lo < hi) {
          const mid = (lo + hi) >> 1;
          if (route.trips[mid]!.times[pos]! >= ready) hi = mid;
          else lo = mid + 1;
        }
        while (lo < route.trips.length && banned.has(route.trips[lo]!)) lo++;
        if (lo < route.trips.length && route.trips[lo]!.times[pos]! <= latest && (trip < 0 || lo < trip)) {
          trip = lo;
          boardPos = pos;
          boardLeave = accessWalk !== null ? route.trips[lo]!.times[pos]! - accessWalk : null;
        }
      }
    }

    // Walking changes: one hop, from stops reached by bus this round, never onto another such stop.
    const next = new Set(byBus);
    for (const s of [...byBus].sort((a, b) => a - b)) {
      for (const [q, ws, wm] of net.footpaths[s]!) {
        if (byBus.has(q)) continue;
        const v = cur[s]! + o.minChangeSeconds + ws;
        if (v < Math.min(best[q]!, target) && v < cur[q]!) {
          cur[q] = v;
          best[q] = v;
          curLab[q] = { kind: "walk", from: s, walkS: ws, walkM: wm };
          next.add(q);
        }
      }
    }

    // Destination: get off a bus at an egress stop, then walk.
    dests.forEach((dest, d) => {
      let found: { s: number; v: number; e: [number, number] } | null = null;
      for (const [s, e] of [...dest].sort((a, b) => a[0] - b[0])) {
        if (curLab[s]?.kind !== "bus") continue;
        const v = cur[s]! + e[0];
        if (v < targets[d]! && (!found || v < found.v)) found = { s, v, e };
      }
      if (found) {
        targets[d] = found.v;
        out[d]!.push({ buses: k, arrival: found.v, egressStop: found.s, egressWalkS: found.e[0], egressWalkM: found.e[1], legs: reconstruct(net, lab, k, found.s) });
      }
    });
    target = Math.max(...targets);
    marked = next;
  }
  return out;
}

function reconstruct(net: RoutingNetwork, lab: (Label | null)[][], k: number, s: number): RawLeg[] {
  const legs: RawLeg[] = [];
  let round = k;
  let stop = s;
  for (let guard = 0; guard < 4 * (k + 2); guard++) {
    while (round > 0 && !lab[round]![stop]) round--;
    const l = lab[round]![stop];
    if (!l) throw new Error(`planner: broken label chain at stop ${net.stopIds[stop]}`);
    if (l.kind === "access") {
      legs.push({ kind: "access", to: stop, walkS: l.walkS, walkM: l.walkM });
      return legs.reverse();
    }
    if (l.kind === "walk") {
      legs.push({ kind: "walk", from: l.from, to: stop, walkS: l.walkS, walkM: l.walkM });
      stop = l.from; // reached by bus in the same round
      continue;
    }
    legs.push({ kind: "bus", route: l.route, trip: l.trip, boardPos: l.boardPos, alightPos: l.alightPos });
    stop = net.routes[l.route]!.stops[l.boardPos]!;
    round--;
  }
  throw new Error("planner: label chain too long");
}

// ---------------------------------------------------------------------------------------------------------------
// Service

export interface PlaceRef {
  type: "stop" | "place";
  stopId?: string;
  name: string;
  municipality?: string | null;
  /** For a place: the town or parish to name it by ("Porto"), not necessarily a municipality. */
  area?: string | null;
  /** For a place: the union of parishes it is in, when `area` names something else. */
  parish?: string;
  latitude: number | null;
  longitude: number | null;
  source?: Place["source"];
  partialMatch?: true;
}

export interface StopRefLite {
  stopId: string;
  name: string | null;
}

export type Leg =
  | { mode: "walk"; from: PlaceRef | StopRefLite; to: PlaceRef | StopRefLite; distanceM: number; minutes: number }
  | {
      mode: "bus";
      line: string;
      lineName: string | null;
      lot: string;
      headsign: string;
      tripId: string;
      serviceDate: string;
      from: StopRefLite;
      to: StopRefLite;
      departureTime: string;
      departure: string;
      arrivalTime: string;
      arrival: string;
      stops: number;
      realtime: {
        estimatedDepartureTime: string | null;
        departureDelayMinutes: number | null;
        estimatedArrivalTime: string | null;
        arrivalDelayMinutes: number | null;
      } | null;
    };

export interface Itinerary {
  leaveTime: string;
  leave: string;
  arriveTime: string;
  arrive: string;
  durationMinutes: number;
  buses: number;
  transfers: number;
  walkM: number;
  legs: Leg[];
}

export interface TripPlan {
  from: PlaceRef;
  to: PlaceRef;
  otherPlaces?: { from?: Place[]; to?: Place[] };
  date: string;
  after: string;
  timetable: TimetableInfo;
  /** applied: the search used live times of the buses on the road (liveTrips of them). */
  realtime: { applied: boolean; liveTrips: number };
  assumptions: PlannerOptions;
  itineraries: Itinerary[];
  /**
   * Buses that leave before itineraries[backupFor] and arrive later (so the itineraries hide them), each with its best
   * way on: worth taking if they come first or that itinerary's bus runs late. Only those that beat waiting for the
   * next itinerary.
   */
  backups: (Itinerary & { backupFor: number })[];
  note?: string;
}

export interface PlanRequest {
  from: string;
  to: string;
  date: string;
  after?: string;
  maxTransfers?: number;
  maxWalkM?: number;
  limit?: number;
  now?: number;
}

export interface PlanManyRequest extends Omit<PlanRequest, "to"> {
  to: string[];
}

export interface DestinationResult {
  /** The destination as given. */
  to: string;
  /** Where it was resolved to; absent when it could not be. */
  destination?: PlaceRef;
  /** Other geocoder answers for a place name. */
  otherPlaces?: Place[];
  itineraries: Itinerary[];
  note?: string;
  /** This destination failed; the others are unaffected. */
  error?: { code: string; message: string; details?: unknown };
}

/** The answer to "one origin to several destinations", generic over operators: another provider returns the same shape. */
export interface TripPlans {
  /** Which operator's network these journeys are on. */
  provider: string;
  from: PlaceRef;
  otherPlaces?: Place[];
  date: string;
  after: string;
  timetable: TimetableInfo;
  realtime: { applied: boolean; liveTrips: number };
  assumptions: PlannerOptions;
  /** One per destination, in input order. */
  results: DestinationResult[];
}

export class PlannerService {
  /**
   * Routing networks per timetable and date. Keyed weakly by timetable: a network holds its timetable's trips, so
   * when a refresh replaces the timetable the old one and all its networks become garbage at once, instead of
   * staying alive (two full copies in memory) until each date is queried again.
   */
  private readonly nets = new WeakMap<Timetable, Map<string, { index: NetworkIndex; net: RoutingNetwork }>>();

  constructor(
    private readonly network: NetworkService,
    private readonly gtfs: GtfsStore,
    private readonly etas: EtaStore,
  ) {}

  private networkFor(t: Timetable, index: NetworkIndex, date: string): RoutingNetwork {
    let byDate = this.nets.get(t);
    if (!byDate) this.nets.set(t, (byDate = new Map()));
    const hit = byDate.get(date);
    if (hit && hit.index === index) return hit.net;
    const net = buildRoutingNetwork(t, index, date);
    byDate.set(date, { index, net });
    while (byDate.size > 3) byDate.delete(byDate.keys().next().value!);
    return net;
  }

  /** What every search of one request shares: options, network (with live times from now on) and the start time. */
  private async setup(req: { date: string; after?: string; maxTransfers?: number; maxWalkM?: number; limit?: number; now?: number }, defaultLimit = PLANNER_DEFAULTS.limit) {
    const o: PlannerOptions = {
      ...PLANNER_DEFAULTS,
      maxTransfers: req.maxTransfers ?? PLANNER_DEFAULTS.maxTransfers,
      maxWalkM: req.maxWalkM ?? PLANNER_DEFAULTS.maxWalkM,
      limit: req.limit ?? defaultLimit,
    };
    const now = req.now ?? Date.now();
    const index = await this.network.get();
    const t = await this.gtfs.get();
    const cover = coverage(t, dateToInt(req.date), [...new Set(index.lotByAgency.values())]);
    const base = this.networkFor(t, index, req.date);
    return { o, now, index, cover, base };
  }

  /** The routing network for a search starting at t0 (epoch s): with live times when it starts about now or later. */
  private async liveNetwork(s: { base: RoutingNetwork; index: NetworkIndex; now: number }, req: { date: string; after?: string }) {
    const today = lisbonNow(s.now).date;
    const nowS = Math.round(s.now / 1000);
    let t0 = Math.round((req.after ? lisbonToEpoch(req.date, req.after) : req.date === today ? s.now : lisbonToEpoch(req.date, "00:00")) / 1000);

    // Live times, when the search starts about now or later: buses on the road are where their ETAs say.
    // Nobody can leave in the past, so the search then starts no earlier than now.
    let net = s.base;
    let liveTrips = 0;
    let applied = false;
    if (t0 >= nowS - LIVE_GRACE_S) {
      let snapshot: EtaSnapshot | null = null;
      try {
        snapshot = await this.etas.snapshot();
      } catch {
        snapshot = null; // the timetable answer stands without live data
      }
      if (snapshot) {
        ({ net, liveTrips } = withLiveTimes(s.base, snapshot, s.index, nowS));
        applied = true;
        t0 = Math.max(t0, nowS);
      }
    }
    return { net, t0, liveTrips, applied };
  }

  async plan(req: PlanRequest): Promise<TripPlan> {
    const { o, now, index, cover, base } = await this.setup(req);

    const [from, to] = await Promise.all([this.endpoint(req.from, index, base, o), this.endpoint(req.to, index, base, o)]);
    if (from.ref.stopId && from.ref.stopId === to.ref.stopId) throw badRequest("SAME_ORIGIN_AND_DESTINATION", "Origin and destination are the same stop.");

    const { net, t0, liveTrips, applied } = await this.liveNetwork({ base, index, now }, req);

    // Repeated searches, each leaving just after the earliest departure found by the previous one.
    const raw: RawJourney[] = [];
    let start = t0;
    for (let i = 0; i < MAX_SEARCHES && start <= t0 + HORIZON_S; i++) {
      const found = raptor(net, from.stops, to.stops, start, o.maxTransfers + 1, o);
      if (found.length === 0) break;
      raw.push(...found);
      start = Math.min(...found.map((j) => leaveOf(net, j))) + 60;
    }

    const options = paretoAndSort(dedupe(raw.filter((j) => leaveOf(net, j) <= t0 + HORIZON_S)), net).slice(0, o.limit);

    const ranked: { at: number[]; it: Itinerary; j?: RawJourney }[] = options.map((j) => ({
      at: [leaveOf(net, j), j.arrival, j.buses],
      it: this.format(j, net, index, from.ref, to.ref),
      j,
    }));
    const walkOnly = walkOnlyOption(from.ref, to.ref, o, t0);
    if (walkOnly) ranked.push({ at: [t0, walkOnly.arrival, 0], it: walkOnly.it });
    ranked.sort((a, b) => a.at[0]! - b.at[0]! || a.at[1]! - b.at[1]! || a.at[2]! - b.at[2]!);
    const shown = ranked.slice(0, o.limit);
    const itineraries = shown.map((x) => x.it);
    const mains = shown.flatMap((x, i) => (x.j ? [{ j: x.j, i }] : []));
    const backups = findBackups(net, from.stops, to.stops, mains, t0, o).map(({ j, backupFor }) => ({
      ...this.format(j, net, index, from.ref, to.ref),
      backupFor,
    }));
    const otherPlaces =
      from.others.length || to.others.length
        ? { ...(from.others.length ? { from: from.others } : {}), ...(to.others.length ? { to: to.others } : {}) }
        : undefined;
    return {
      from: from.ref,
      to: to.ref,
      ...(otherPlaces ? { otherPlaces } : {}),
      date: req.date,
      after: epochToLisbonIso(t0 * 1000),
      timetable: cover,
      realtime: { applied, liveTrips },
      assumptions: o,
      itineraries,
      backups,
      ...(itineraries.length === 0 ? { note: noJourneyNote(o) } : {}),
    };
  }

  /**
   * One origin to several destinations (at most MAX_DESTINATIONS), in input order. The origin is resolved once and each
   * search round is scanned once for all destinations still looking; a destination that cannot be resolved gets its
   * own error and does not fail the others. Each result's itineraries are those `plan` finds for it alone (no backups).
   */
  async planMany(req: PlanManyRequest): Promise<TripPlans> {
    if (req.to.length === 0 || req.to.length > MAX_DESTINATIONS) {
      throw badRequest("INVALID_DESTINATIONS", `Pass between 1 and ${MAX_DESTINATIONS} destinations.`);
    }
    const { o, now, index, cover, base } = await this.setup(req, MANY_DEFAULT_LIMIT);
    const [from, ...settled] = await Promise.all([
      this.endpoint(req.from, index, base, o),
      ...req.to.map((input) => this.endpoint(input, index, base, o).then((value) => ({ value }), (error: unknown) => ({ error }))),
    ]);
    const tos = settled as ({ value: Awaited<ReturnType<PlannerService["endpoint"]>> } | { error: unknown })[];
    const { net, t0, liveTrips, applied } = await this.liveNetwork({ base, index, now }, req);

    interface Dest { input: string; to: Awaited<ReturnType<PlannerService["endpoint"]>>; raw: RawJourney[]; start: number; done: boolean }
    const results: DestinationResult[] = new Array(req.to.length);
    const dests = new Map<number, Dest>();
    tos.forEach((r, i) => {
      const input = req.to[i]!;
      if ("error" in r) return void (results[i] = { to: input, itineraries: [], error: errorOf(r.error) });
      if (from.ref.stopId && from.ref.stopId === r.value.ref.stopId) {
        return void (results[i] = { to: input, destination: r.value.ref, itineraries: [], error: { code: "SAME_ORIGIN_AND_DESTINATION", message: "Origin and destination are the same stop." } });
      }
      dests.set(i, { input, to: r.value, raw: [], start: t0, done: false });
    });

    // Repeated searches as in `plan`; destinations leaving at the same start share a pass.
    for (let round = 0; round < MAX_SEARCHES; round++) {
      const groups = new Map<number, number[]>();
      for (const [i, d] of dests) if (!d.done && d.start <= t0 + HORIZON_S) groups.set(d.start, [...(groups.get(d.start) ?? []), i]);
      if (groups.size === 0) break;
      for (const [start, ids] of groups) {
        const found = raptorMany(net, from.stops, ids.map((i) => dests.get(i)!.to.stops), start, o.maxTransfers + 1, o);
        ids.forEach((i, k) => {
          const d = dests.get(i)!;
          const js = found[k]!;
          if (js.length === 0) d.done = true;
          else {
            d.raw.push(...js);
            d.start = Math.min(...js.map((j) => leaveOf(net, j))) + 60;
          }
        });
      }
    }

    for (const [i, d] of dests) {
      const options = paretoAndSort(dedupe(d.raw.filter((j) => leaveOf(net, j) <= t0 + HORIZON_S)), net).slice(0, o.limit);
      const ranked: { at: number[]; it: Itinerary }[] = options.map((j) => ({ at: [leaveOf(net, j), j.arrival, j.buses], it: this.format(j, net, index, from.ref, d.to.ref) }));
      const walkOnly = walkOnlyOption(from.ref, d.to.ref, o, t0);
      if (walkOnly) ranked.push({ at: [t0, walkOnly.arrival, 0], it: walkOnly.it });
      ranked.sort((a, b) => a.at[0]! - b.at[0]! || a.at[1]! - b.at[1]! || a.at[2]! - b.at[2]!);
      const itineraries = ranked.slice(0, o.limit).map((x) => x.it);
      results[i] = {
        to: d.input,
        destination: d.to.ref,
        ...(d.to.others.length ? { otherPlaces: d.to.others } : {}),
        itineraries,
        ...(itineraries.length === 0 ? { note: noJourneyNote(o) } : {}),
      };
    }
    return {
      provider: PROVIDER,
      from: from.ref,
      ...(from.others.length ? { otherPlaces: from.others } : {}),
      date: req.date,
      after: epochToLisbonIso(t0 * 1000),
      timetable: cover,
      realtime: { applied, liveTrips },
      assumptions: o,
      results,
    };
  }

  /** A stop id (plus the stops within transfer radius of it), or a place / "lat,lon" (plus the stops within maxWalkM). */
  private async endpoint(
    input: string,
    index: NetworkIndex,
    net: RoutingNetwork,
    o: PlannerOptions,
  ): Promise<{ ref: PlaceRef; stops: Endpoint; others: Place[] }> {
    const raw = input.trim();
    const stops: Endpoint = new Map();
    if (LEGACY_STOP_RE.test(raw.toLowerCase()) || /^\d+$/.test(raw)) {
      const stop = resolveStopId(index, raw);
      const si = net.stopIndex.get(stop.id);
      if (si !== undefined) {
        stops.set(si, [0, 0]);
        for (const [q, ws, wm] of net.footpaths[si]!) stops.set(q, [ws, wm]);
      } else {
        // No bus calls at this pole on the day; nearby stops may still be served.
        for (const [s, d] of nearby(index, net, stop.latitude, stop.longitude, o.transferRadiusM)) stops.set(s, [walkSeconds(d, o), walkMetres(d, o)]);
      }
      return { ref: stopRef(stop), stops, others: [] };
    }
    const located = await this.network.locate(raw, index);
    const p = located.place;
    for (const [s, d] of nearby(index, net, p.latitude, p.longitude, o.maxWalkM)) stops.set(s, [walkSeconds(d, o), walkMetres(d, o)]);
    if (stops.size === 0) throw notFound("NO_STOPS_NEARBY", `No UNIR stop with service on this day within ${o.maxWalkM} m of ${p.name}.`, { place: p });
    return {
      ref: {
        type: "place",
        name: p.name,
        latitude: p.latitude,
        longitude: p.longitude,
        source: p.source,
        area: p.area,
        ...(p.parish ? { parish: p.parish } : {}),
        ...(p.partialMatch ? { partialMatch: p.partialMatch } : {}),
      },
      stops,
      others: located.others,
    };
  }

  private format(
    j: RawJourney,
    net: RoutingNetwork,
    index: NetworkIndex,
    from: PlaceRef,
    to: PlaceRef,
  ): Itinerary {
    const legs: Leg[] = [];
    const brief = (s: number): StopRefLite => ({ stopId: net.stopIds[s]!, name: index.stopById.get(net.stopIds[s]!)?.name ?? null });
    let walkM = 0;
    for (const l of j.legs) {
      if (l.kind === "access") {
        if (l.walkM > 0) legs.push({ mode: "walk", from, to: brief(l.to), distanceM: l.walkM, minutes: Math.ceil(l.walkS / 60) });
        walkM += l.walkM;
        continue;
      }
      if (l.kind === "walk") {
        legs.push({ mode: "walk", from: brief(l.from), to: brief(l.to), distanceM: l.walkM, minutes: Math.ceil(l.walkS / 60) });
        walkM += l.walkM;
        continue;
      }
      const route = net.routes[l.route]!;
      const rt = route.trips[l.trip]!;
      const trip = rt.trip;
      const sched = rt.scheduled ?? rt.times;
      const dep = sched[l.boardPos]!;
      const arr = sched[l.alightPos]!;
      const fromStop = route.stops[l.boardPos]!;
      const toStop = route.stops[l.alightPos]!;
      const estDep = rt.scheduled ? rt.times[l.boardPos]! : null;
      const estArr = rt.scheduled ? rt.times[l.alightPos]! : null;
      const line = index.lineByNumber.get(trip.line);
      const leg: Leg = {
        mode: "bus",
        line: trip.line,
        lineName: line?.name ?? null,
        lot: trip.lot,
        headsign: trip.headsign,
        tripId: trip.id,
        serviceDate: rt.serviceDate,
        from: brief(fromStop),
        to: brief(toStop),
        departureTime: epochToLisbonTime(dep * 1000),
        departure: epochToLisbonIso(dep * 1000),
        arrivalTime: epochToLisbonTime(arr * 1000),
        arrival: epochToLisbonIso(arr * 1000),
        stops: l.alightPos - l.boardPos,
        realtime:
          estDep !== null || estArr !== null
            ? {
                estimatedDepartureTime: estDep !== null ? epochToLisbonTime(estDep * 1000) : null,
                departureDelayMinutes: estDep !== null ? Math.round((estDep - dep) / 60) : null,
                estimatedArrivalTime: estArr !== null ? epochToLisbonTime(estArr * 1000) : null,
                arrivalDelayMinutes: estArr !== null ? Math.round((estArr - arr) / 60) : null,
              }
            : null,
      };
      legs.push(leg);
    }
    if (j.egressWalkM > 0) legs.push({ mode: "walk", from: brief(j.egressStop), to, distanceM: j.egressWalkM, minutes: Math.ceil(j.egressWalkS / 60) });
    walkM += j.egressWalkM;
    const leave = leaveOf(net, j);
    return {
      leaveTime: epochToLisbonTime(leave * 1000),
      leave: epochToLisbonIso(leave * 1000),
      arriveTime: epochToLisbonTime(j.arrival * 1000),
      arrive: epochToLisbonIso(j.arrival * 1000),
      durationMinutes: Math.round((j.arrival - leave) / 60),
      buses: j.buses,
      transfers: j.buses - 1,
      walkM,
      legs,
    };
  }
}

const noJourneyNote = (o: PlannerOptions) =>
  `No journey with at most ${o.maxTransfers} change(s) leaves within ${HORIZON_S / 3600} h. Try another time or date, more changes (maxTransfers), or a longer walk (maxWalk).`;

function errorOf(e: unknown): { code: string; message: string; details?: unknown } {
  if (e instanceof AppError) return { code: e.code, message: e.message, ...(e.details ? { details: e.details } : {}) };
  if (e instanceof HubApiError) return { code: "HUB_ERROR", message: e.message };
  throw e;
}

function stopRef(s: Stop): PlaceRef {
  return { type: "stop", stopId: s.id, name: s.name, municipality: s.municipality, latitude: s.latitude, longitude: s.longitude };
}

/** Stops served on the day within radius (straight line) of a point, as [stop index, metres]. */
function nearby(index: NetworkIndex, net: RoutingNetwork, lat: number, lon: number, radiusM: number): [number, number][] {
  const out: [number, number][] = [];
  for (const s of index.stops) {
    const si = net.stopIndex.get(s.id);
    if (si === undefined) continue;
    const d = haversineMeters(lat, lon, s.latitude, s.longitude);
    if (d <= radiusM) out.push([si, d]);
  }
  return out.sort((a, b) => a[0] - b[0]);
}

/** When one must leave the origin: first bus departure minus the walk to it. */
function leaveOf(net: RoutingNetwork, j: RawJourney): number {
  const access = j.legs[0]?.kind === "access" ? j.legs[0].walkS : 0;
  const bus = j.legs.find((l) => l.kind === "bus") as Extract<RawLeg, { kind: "bus" }>;
  return net.routes[bus.route]!.trips[bus.trip]!.times[bus.boardPos]! - access;
}

function signature(net: RoutingNetwork, j: RawJourney): string {
  return j.legs
    .map((l) =>
      l.kind === "bus" ? `${net.routes[l.route]!.trips[l.trip]!.trip.id}@${l.boardPos}-${l.alightPos}` : l.kind === "walk" ? `w${l.from}-${l.to}` : `a${l.to}`,
    )
    .concat(`e${j.egressStop}`)
    .join(" ");
}

function dedupe(js: RawJourney[]): RawJourney[] {
  const seen = new Map<string, RawJourney>();
  return js.filter((j) => {
    const k = `${j.arrival}|${j.buses}|${j.legs.length}|${JSON.stringify(j.legs)}|${j.egressStop}`;
    if (seen.has(k)) return false;
    seen.set(k, j);
    return true;
  });
}

/** Drops options another beats on all of leave (later), arrival (earlier) and buses (fewer); sorts the rest. */
function paretoAndSort(js: RawJourney[], net: RoutingNetwork): RawJourney[] {
  const keyed = js.map((j) => ({ j, leave: leaveOf(net, j), sig: signature(net, j) }));
  const kept = keyed.filter(
    (a) =>
      !keyed.some(
        (b) =>
          b !== a &&
          b.leave >= a.leave &&
          b.j.arrival <= a.j.arrival &&
          b.j.buses <= a.j.buses &&
          (b.leave > a.leave || b.j.arrival < a.j.arrival || b.j.buses < a.j.buses),
      ),
  );
  // Identical (leave, arrival, buses) with different legs: keep the first by signature.
  const uniq = new Map<string, (typeof kept)[number]>();
  for (const x of kept.sort((a, b) => cmp(a.sig, b.sig))) {
    const k = `${x.leave}|${x.j.arrival}|${x.j.buses}`;
    if (!uniq.has(k)) uniq.set(k, x);
  }
  return [...uniq.values()].sort((a, b) => a.leave - b.leave || a.j.arrival - b.j.arrival || a.j.buses - b.j.buses || cmp(a.sig, b.sig)).map((x) => x.j);
}

/**
 * Backups for the options (mains, sorted by leave, with their index among the itineraries). In the gap before each
 * option, from just after the one before (or t0), every bus one could board, with its best ways on (fewest buses,
 * earliest arrival). Each search in a gap finds the best journeys leaving in it; the gap is then split at their
 * departures and searched again, so a bus that leaves earlier but arrives later is not lost behind a better one.
 * Kept: those no other option beats on all of leave, arrival and buses, besides the one they back up (they arrive
 * later than it by construction). Backups never hide each other across buses: either bus may run late. None rides
 * an option's first bus, from the start or by changing onto it: if that bus runs late, so does the backup. Those
 * buses are left out of the searches, so the next best way on is found instead.
 */
function findBackups(
  net: RoutingNetwork,
  origin: Endpoint,
  dest: Endpoint,
  mains: { j: RawJourney; i: number }[],
  t0: number,
  o: PlannerOptions,
): { j: RawJourney; backupFor: number }[] {
  const mainKeys = mains.map((m) => ({ ...m, leave: leaveOf(net, m.j) }));
  const firstTrip = (j: RawJourney): RTrip => {
    const bus = j.legs.find((l) => l.kind === "bus") as Extract<RawLeg, { kind: "bus" }>;
    return net.routes[bus.route]!.trips[bus.trip]!;
  };
  const mainBuses = new Set(mainKeys.map((m) => firstTrip(m.j)));
  const found: { j: RawJourney; leave: number; backupFor: number }[] = [];
  let budget = MAX_BACKUP_SEARCHES;

  const search = (from: number, until: number, backupFor: number) => {
    if (from > until || budget <= 0) return;
    budget--;
    const js = raptor(net, origin, dest, from, o.maxTransfers + 1, o, until, mainBuses);
    if (js.length === 0) return;
    const leaves = [...new Set(js.map((j) => leaveOf(net, j)))].sort((a, b) => a - b);
    for (const j of js) found.push({ j, leave: leaveOf(net, j), backupFor });
    search(from, leaves[0]! - 1, backupFor);
    for (let k = 1; k < leaves.length; k++) search(leaves[k - 1]! + 1, leaves[k]! - 1, backupFor);
    search(leaves[leaves.length - 1]! + 1, until, backupFor);
  };
  let prev = t0 - 1;
  for (const m of mainKeys) {
    search(prev + 1, m.leave - 1, m.i);
    prev = m.leave;
  }

  const beats = (a: { leave: number; j: RawJourney }, b: { leave: number; j: RawJourney }) =>
    a.leave >= b.leave && a.j.arrival <= b.j.arrival && a.j.buses <= b.j.buses;
  const keyed = dedupe(found.map((f) => f.j)).map((j) => {
    const f = found.find((x) => x.j === j)!;
    return { ...f, sig: signature(net, j), tripId: firstTrip(j).trip.id };
  });
  const kept = keyed.filter(
    (c) =>
      !mainKeys.some((m) => m.i !== c.backupFor && beats(m, c)) &&
      // Same first bus, wherever boarded: only its best ways on. Boarding it further along, leaving later for the
      // same arrival, beats walking to an earlier stop of it (searches capped before it reaches the nearer stop find those).
      !keyed.some(
        (d) =>
          d !== c &&
          d.tripId === c.tripId &&
          beats(d, c) &&
          (d.leave > c.leave || d.j.arrival < c.j.arrival || d.j.buses < c.j.buses || cmp(d.sig, c.sig) < 0),
      ),
  );
  return kept
    .sort((a, b) => a.leave - b.leave || a.j.arrival - b.j.arrival || a.j.buses - b.j.buses || cmp(a.sig, b.sig))
    .slice(0, o.limit)
    .map(({ j, backupFor }) => ({ j, backupFor }));
}

/** Walking all the way, when the two ends are within maxWalkM (straight line). */
function walkOnlyOption(from: PlaceRef, to: PlaceRef, o: PlannerOptions, t0: number): { arrival: number; it: Itinerary } | null {
  if (from.latitude === null || from.longitude === null || to.latitude === null || to.longitude === null) return null;
  const d = haversineMeters(from.latitude, from.longitude, to.latitude, to.longitude);
  if (d > o.maxWalkM) return null;
  const secs = walkSeconds(d, o);
  return {
    arrival: t0 + secs,
    it: {
      leaveTime: epochToLisbonTime(t0 * 1000),
      leave: epochToLisbonIso(t0 * 1000),
      arriveTime: epochToLisbonTime((t0 + secs) * 1000),
      arrive: epochToLisbonIso((t0 + secs) * 1000),
      durationMinutes: Math.ceil(secs / 60),
      buses: 0,
      transfers: 0,
      walkM: walkMetres(d, o),
      legs: [{ mode: "walk", from, to, distanceM: walkMetres(d, o), minutes: Math.ceil(secs / 60) }],
    },
  };
}
