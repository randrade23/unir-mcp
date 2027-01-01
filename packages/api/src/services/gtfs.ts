import { strFromU8, unzipSync } from "fflate";
import type { HubClient } from "../hub/client.js";
import type { HubPlan } from "../hub/types.js";
import { Cached } from "../lib/cache.js";
import { badRequest } from "../lib/errors.js";
import { cmp, cmpLineNumber } from "../lib/text.js";
import { addDays, lisbonNow } from "../lib/time.js";
import { hasEnded } from "./ended-lines.js";
import { STAND_IN_DAYS, standInDay } from "./stand-in.js";

/**
 * Timetables come from each lot's **active plan** GTFS, listed by the hub at `/53JAZ/plans`.
 *
 * Not used, and why (checked 2026-12-07):
 * - The hub's per-pattern JSON still served UT3's previous plan (F5UJE, inactive since 2026-11-10).
 * - The hub's merged GTFS (`/plans/gtfs`) drops `calendar.txt`, so UT3, whose services are defined there,
 *   had no service dates at all.
 *
 * Per-lot feeds use bare ids. They are qualified the way the hub does (tmlmobilidade/go, hub/packages/utils/
 * qualified-ids): trips and services `[plan][agency]id`, routes and patterns `[agency]id`. All live ETA trip ids
 * matched (397/397). Stops in per-lot feeds are pole codes ("prg:mai:552"), our canonical stop id.
 *
 * When a lot's last plan has ended and the hub lists no other (every lot, on 2027-01-01), that plan stands in for up to
 * STAND_IN_DAYS, each date as a like day of the plan, and answers say `confirmed: false`. The owner's choice over showing
 * no times. A new active plan replaces it by itself.
 */

/** The plan list is read every hour, so that a new plan is found soon. */
const PLANS_TTL_MS = 60 * 60 * 1000;
/** The plans' files are downloaded again when the list of plans in use changes, and every 6 h. */
const FILES_TTL_MS = 6 * 60 * 60 * 1000;

export interface PlanRef {
  planId: string;
  agencyId: string;
  lot: string;
  /** YYYYMMDD, inclusive. */
  activeFrom: number;
  activeUntil: number;
  /** The last date the plan may stand in for, after its end. */
  standInUntil?: number;
}

/** A stop as the plan files describe it. */
export interface PlanPole {
  name: string;
  latitude: number;
  longitude: number;
  locality: string | null;
  parish: string | null;
  municipality: string | null;
}

export interface GtfsStopTime {
  /** Pole id, e.g. "prg:mai:552". */
  stopId: string;
  sequence: number;
  /** Seconds after midnight of the service date; may exceed 24 h. */
  seconds: number;
  /** "HH:MM:SS" as in the feed. */
  time: string;
  distance: number | null;
}

export interface GtfsTrip {
  /** Qualified, as in the hub's realtime feeds: "[plan][agency]tripId". */
  id: string;
  agencyId: string;
  lot: string;
  /** Line number (route_short_name). */
  line: string;
  /** "[agency]rt:…" */
  patternId: string;
  /** "[plan][agency]serviceId" */
  serviceId: string;
  headsign: string;
  direction: number;
  /** Sorted by sequence. */
  stopTimes: GtfsStopTime[];
}

export interface GtfsCall {
  trip: GtfsTrip;
  /** Index into trip.stopTimes. */
  index: number;
}

export interface Timetable {
  plans: PlanRef[];
  /** Service dates (YYYYMMDD), already limited to the plan's active range. */
  serviceDates: Map<string, Set<number>>;
  serviceLastDate: Map<string, number>;
  /** Services some trip runs on: a service with dates but no trip carries no bus. */
  tripServices: Set<string>;
  trips: Map<string, GtfsTrip>;
  /** pole id -> calls there, sorted by time then trip id. */
  callsByStop: Map<string, GtfsCall[]>;
  /** line number -> trips, sorted by pattern, first time, trip id. */
  tripsByLine: Map<string, GtfsTrip[]>;
  /** pole id -> what the plan files say of it. */
  poles: Map<string, PlanPole>;
  /** "agencyId|line number" -> its route. */
  routes: Map<string, { name: string; color?: string; textColor?: string }>;
  warnings: string[];
}

export type GtfsFiles = Partial<Record<"stops.txt" | "calendar.txt" | "calendar_dates.txt" | "trips.txt" | "stop_times.txt" | "routes.txt", string>>;

/**
 * The plans to read: each lot's active ones or, when it has none, the last one that ended, if that was at most
 * STAND_IN_DAYS ago. The one that ends last also gets the dates it may stand in for: up to the next plan listed.
 */
export function plansInUse(plans: HubPlan[], lots: Map<string, string>, today: number): { plan: HubPlan; ref: PlanRef }[] {
  const out: { plan: HubPlan; ref: PlanRef }[] = [];
  for (const [agencyId, lot] of lots) {
    const own = plans.filter((p) => p.agency_id === agencyId);
    const latest = (list: HubPlan[]) => [...list].sort((a, b) => b.active_until - a.active_until || b.active_from - a.active_from || cmp(a._id, b._id))[0];
    let used = own.filter((p) => p.is_active);
    if (!used.length) {
      const last = latest(own.filter((p) => p.active_until < today && today <= plusDays(p.active_until, STAND_IN_DAYS)));
      used = last ? [last] : [];
    }
    const last = latest(used);
    for (const plan of used) {
      const ref: PlanRef = { planId: plan._id, agencyId, lot, activeFrom: plan.active_from, activeUntil: plan.active_until };
      if (plan === last) {
        const next = Math.min(...own.filter((p) => p.active_from > Math.max(plan.active_until, today)).map((p) => p.active_from));
        ref.standInUntil = Math.min(plusDays(plan.active_until, STAND_IN_DAYS), Number.isFinite(next) ? plusDays(next, -1) : Infinity);
      }
      out.push({ plan, ref });
    }
  }
  return out.sort((a, b) => cmp(a.ref.agencyId, b.ref.agencyId) || cmp(a.ref.planId, b.ref.planId));
}

export class GtfsStore {
  private readonly cache: Cached<Timetable>;
  private held?: { key: string; at: number; timetable: Timetable };

  constructor(
    private readonly hub: HubClient,
    private readonly lotByAgency: () => Promise<Map<string, string>>,
    private readonly now: () => number = Date.now,
  ) {
    this.cache = new Cached(() => this.load(), PLANS_TTL_MS, now);
  }

  get(): Promise<Timetable> {
    return this.cache.get();
  }

  private async load(): Promise<Timetable> {
    const [plans, lots] = await Promise.all([this.hub.org<HubPlan[]>("/plans"), this.lotByAgency()]);
    const used = plansInUse(plans, lots, isoToInt(lisbonNow(this.now()).date));
    const key = JSON.stringify(used.map(({ plan, ref }) => [ref, plan.hash]));
    const held = this.held;
    // No plan at all is no reason to forget the one held, which knows itself how long it may stand in.
    if (held && (!used.length || (held.key === key && this.now() - held.at < FILES_TTL_MS))) return held.timetable;
    // One plan at a time: only one lot's zip and text is alive at once, and the builder keeps parsed trips only.
    // Sorted as buildTimetable does, so the result does not depend on the order the hub lists plans.
    const builder = new TimetableBuilder();
    let read = 0;
    let failure: unknown;
    for (const { plan, ref } of used) {
      try {
        // Pre-signed URLs expire, which is why /plans is read again on every load.
        builder.add(ref, unzipGtfs(await this.hub.binaryUrl(plan.operation_gtfs_normalized_url)));
        read++;
      } catch (err) {
        // The hub may drop the file of a plan that ended: then the other lots still answer. Anything held is better.
        if (plan.is_active || held) throw err;
        failure = err;
        console.warn(`[gtfs] ${ref.lot}: the file of the ended plan ${ref.planId} could not be read`);
      }
    }
    if (failure && !read) throw failure;
    const timetable = builder.finish();
    for (const w of timetable.warnings) console.warn(`[gtfs] ${w}`);
    this.held = { key, at: this.now(), timetable };
    return timetable;
  }
}

export function unzipGtfs(zip: Uint8Array): GtfsFiles {
  const wanted = new Set(["stops.txt", "calendar.txt", "calendar_dates.txt", "trips.txt", "stop_times.txt", "routes.txt"]);
  const files = unzipSync(zip, { filter: (f) => wanted.has(f.name) });
  return Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strFromU8(v)])) as GtfsFiles;
}

/** Builds one timetable from the active plans. Pure and deterministic. */
export function buildTimetable(plans: { ref: PlanRef; files: GtfsFiles }[]): Timetable {
  const builder = new TimetableBuilder();
  for (const p of [...plans].sort((a, b) => cmp(a.ref.agencyId, b.ref.agencyId) || cmp(a.ref.planId, b.ref.planId))) builder.add(p.ref, p.files);
  return builder.finish();
}

/**
 * Builds a timetable one plan at a time, so a caller can drop each plan's raw files before reading the next.
 * Add plans sorted by (agencyId, planId) for a deterministic result.
 */
export class TimetableBuilder {
  private readonly refs: PlanRef[] = [];
  private readonly serviceDates = new Map<string, Set<number>>();
  private readonly trips = new Map<string, GtfsTrip>();
  private readonly dropped = new Set<string>();
  private readonly poles: Timetable["poles"] = new Map();
  private readonly routes: Timetable["routes"] = new Map();
  /** Each CSV field is a fresh string; a few hundred thousand stop ids and times repeat across ~1M stop times. Keep one copy of each. */
  private readonly interned = new Map<string, string>();

  private intern(v: string): string {
    const hit = this.interned.get(v);
    if (hit !== undefined) return hit;
    this.interned.set(v, v);
    return v;
  }

  add(ref: PlanRef, files: GtfsFiles): void {
    const { serviceDates, trips, dropped } = this;
    this.refs.push(ref);
    const q = (id: string) => `[${ref.planId}][${ref.agencyId}]${id}`;
    for (const [sid, dates] of serviceCalendar(files, ref.activeFrom, ref.activeUntil)) serviceDates.set(q(sid), dates);

    const routeLine = new Map<string, string>();
    forEachRow(files["routes.txt"], (r) => {
      if (!r.route_id) return;
      const line = r.route_short_name ?? "";
      routeLine.set(r.route_id, line);
      const key = `${ref.agencyId}|${line}`;
      if (line && !this.routes.has(key)) this.routes.set(key, { name: r.route_long_name ?? "", color: r.route_color || undefined, textColor: r.route_text_color || undefined });
    });
    forEachRow(files["stops.txt"], (r) => {
      const latitude = Number(r.stop_lat);
      const longitude = Number(r.stop_lon);
      if (!r.stop_id || !r.stop_name || !latitude || !longitude || this.poles.has(r.stop_id)) return;
      this.poles.set(this.intern(r.stop_id), {
        name: r.stop_name,
        latitude,
        longitude,
        locality: r.locality_name || null,
        parish: r.parish_name || null,
        municipality: r.municipality_name || null,
      });
    });

    const local = new Map<string, GtfsTrip>();
    forEachRow(files["trips.txt"], (r) => {
      if (!r.trip_id) return;
      const id = q(r.trip_id);
      if (local.has(id) || trips.has(id)) {
        dropped.add(id);
        return;
      }
      local.set(id, {
        id,
        agencyId: ref.agencyId,
        lot: ref.lot,
        line: routeLine.get(r.route_id ?? "") || r.trip_short_name || "",
        patternId: `[${ref.agencyId}]${r.pattern_id || r.shape_id || ""}`,
        serviceId: q(r.service_id ?? ""),
        headsign: r.trip_headsign ?? "",
        direction: Number(r.direction_id ?? 0),
        stopTimes: [],
      });
    });
    forEachRow(files["stop_times.txt"], (r) => {
      const trip = local.get(q(r.trip_id ?? ""));
      if (!trip) return;
      const time = this.intern(r.departure_time || r.arrival_time || "");
      const seconds = parseServiceTime(time);
      if (seconds === null || !r.stop_id) return;
      const dist = r.shape_dist_traveled ? Number(r.shape_dist_traveled) : NaN;
      trip.stopTimes.push({ stopId: this.intern(r.stop_id), sequence: Number(r.stop_sequence), seconds, time, distance: Number.isFinite(dist) ? dist : null });
    });
    this.standIn(ref, local);
    for (const [id, trip] of local) trips.set(id, trip);
  }

  /** Gives the plan's services the dates after its end, each as a like day of the plan (see stand-in.ts). */
  private standIn(ref: PlanRef, local: Map<string, GtfsTrip>): void {
    if (ref.standInUntil === undefined) return;
    const own = new Set<string>();
    for (const trip of local.values()) {
      // A line that ended with the plan keeps its dates in a service of its own, which gets no more.
      if (hasEnded(trip.line, addDays(intToIso(ref.activeUntil), 1))) {
        const dates = this.serviceDates.get(trip.serviceId);
        trip.serviceId = this.intern(`${trip.serviceId}#ended`);
        if (dates && !this.serviceDates.has(trip.serviceId)) this.serviceDates.set(trip.serviceId, new Set(dates));
      } else own.add(trip.serviceId);
    }
    const byDate = new Map<string, Set<string>>();
    for (const sid of own) {
      for (const d of this.serviceDates.get(sid) ?? []) {
        const date = intToIso(d);
        byDate.set(date, (byDate.get(date) ?? new Set()).add(sid));
      }
    }
    const none: ReadonlySet<string> = new Set();
    const until = intToIso(ref.activeUntil);
    for (let d = addDays(until, 1); d <= intToIso(ref.standInUntil); d = addDays(d, 1)) {
      const like = standInDay(d, intToIso(ref.activeFrom), until, (x) => byDate.get(x) ?? none);
      if (like) for (const sid of byDate.get(like)!) this.serviceDates.get(sid)!.add(isoToInt(d));
    }
  }

  finish(): Timetable {
    const warnings: string[] = [];
    const sorted = [...this.refs].sort((a, b) => cmp(a.agencyId, b.agencyId) || cmp(a.planId, b.planId));
    const { serviceDates, trips, dropped } = this;
    this.interned.clear();
    return { ...assemble(sorted, serviceDates, trips, dropped, warnings), poles: this.poles, routes: this.routes };
  }
}

function assemble(sorted: PlanRef[], serviceDates: Map<string, Set<number>>, trips: Map<string, GtfsTrip>, dropped: Set<string>, warnings: string[]): Omit<Timetable, "poles" | "routes"> {
  for (const id of dropped) {
    trips.delete(id);
    warnings.push(`trip ${id} appears more than once; dropped`);
  }

  // A lot with two active plans whose ranges overlap: drop the shared dates from both (never pick one).
  for (const a of sorted) {
    for (const b of sorted) {
      if (a.agencyId !== b.agencyId || cmp(a.planId, b.planId) >= 0) continue;
      const from = Math.max(a.activeFrom, b.activeFrom);
      const until = Math.min(a.activeUntil, b.activeUntil);
      if (from > until) continue;
      warnings.push(`${a.lot}: active plans ${a.planId} and ${b.planId} overlap ${from}-${until}; those dates are dropped`);
      for (const [sid, dates] of serviceDates) {
        if (!sid.startsWith(`[${a.planId}]`) && !sid.startsWith(`[${b.planId}]`)) continue;
        for (const d of [...dates]) if (d >= from && d <= until) dates.delete(d);
      }
    }
  }

  const serviceLastDate = new Map<string, number>();
  for (const [sid, dates] of serviceDates) {
    let max = -1;
    for (const d of dates) if (d > max) max = d;
    if (max >= 0) serviceLastDate.set(sid, max);
  }

  const callsByStop = new Map<string, GtfsCall[]>();
  const tripsByLine = new Map<string, GtfsTrip[]>();
  const tripServices = new Set<string>();
  for (const trip of trips.values()) {
    tripServices.add(trip.serviceId);
    trip.stopTimes.sort((a, b) => a.sequence - b.sequence);
    trip.stopTimes.forEach((st, index) => {
      let list = callsByStop.get(st.stopId);
      if (!list) callsByStop.set(st.stopId, (list = []));
      list.push({ trip, index });
    });
    let lt = tripsByLine.get(trip.line);
    if (!lt) tripsByLine.set(trip.line, (lt = []));
    lt.push(trip);
  }
  for (const list of callsByStop.values()) {
    list.sort((a, b) => a.trip.stopTimes[a.index]!.seconds - b.trip.stopTimes[b.index]!.seconds || cmp(a.trip.id, b.trip.id) || a.index - b.index);
  }
  for (const list of tripsByLine.values()) {
    list.sort((a, b) => cmp(a.patternId, b.patternId) || (a.stopTimes[0]?.seconds ?? 0) - (b.stopTimes[0]?.seconds ?? 0) || cmp(a.id, b.id));
  }
  const lineAgencies = new Map<string, Set<string>>();
  for (const t of trips.values()) lineAgencies.set(t.line, (lineAgencies.get(t.line) ?? new Set()).add(t.agencyId));
  for (const [line, ags] of lineAgencies) if (ags.size > 1) warnings.push(`line number ${line} is used by several lots (${[...ags].sort().join(", ")})`);

  return {
    plans: [...sorted].sort((a, b) => cmp(a.lot, b.lot)),
    serviceDates,
    serviceLastDate,
    tripServices,
    trips,
    callsByStop,
    tripsByLine,
    warnings,
  };
}

/**
 * GTFS service dates: calendar.txt weekday rules within start/end, then calendar_dates.txt exceptions
 * (1 adds, 2 removes); finally limited to the plan's active range.
 */
export function serviceCalendar(files: GtfsFiles, activeFrom: number, activeUntil: number): Map<string, Set<number>> {
  const out = new Map<string, Set<number>>();
  const get = (sid: string) => {
    let s = out.get(sid);
    if (!s) out.set(sid, (s = new Set()));
    return s;
  };
  const DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"] as const;
  forEachRow(files["calendar.txt"], (r) => {
    if (!r.service_id) return;
    const set = get(r.service_id);
    const from = Math.max(Number(r.start_date), activeFrom);
    const until = Math.min(Number(r.end_date), activeUntil);
    for (let d = from; d <= until; d = nextDay(d)) {
      if (r[DAYS[weekday(d)]!] === "1") set.add(d);
    }
  });
  forEachRow(files["calendar_dates.txt"], (r) => {
    const d = Number(r.date);
    if (!r.service_id || !Number.isInteger(d)) return;
    if (r.exception_type === "1") get(r.service_id).add(d);
    else if (r.exception_type === "2") get(r.service_id).delete(d);
  });
  for (const dates of out.values()) for (const d of [...dates]) if (d < activeFrom || d > activeUntil) dates.delete(d);
  return out;
}

function toUtc(d: number): Date {
  return new Date(Date.UTC(Math.floor(d / 10000), Math.floor(d / 100) % 100 - 1, d % 100));
}

function weekday(d: number): number {
  return toUtc(d).getUTCDay();
}

function nextDay(d: number): number {
  const dt = toUtc(d);
  dt.setUTCDate(dt.getUTCDate() + 1);
  return dt.getUTCFullYear() * 10000 + (dt.getUTCMonth() + 1) * 100 + dt.getUTCDate();
}

/** Does the trip run on this service date (YYYYMMDD)? */
export function runsOn(t: Timetable, trip: GtfsTrip, day: number): boolean {
  return t.serviceDates.get(trip.serviceId)?.has(day) === true;
}

/** Does the trip run on this date or any later one? */
export function runsFrom(t: Timetable, trip: GtfsTrip, day: number): boolean {
  return (t.serviceLastDate.get(trip.serviceId) ?? -1) >= day;
}

const intToIso = (n: number) => `${String(n).slice(0, 4)}-${String(n).slice(4, 6)}-${String(n).slice(6, 8)}`;
const isoToInt = (date: string) => Number(date.replaceAll("-", ""));
const plusDays = (n: number, days: number) => isoToInt(addDays(intToIso(n), days));

export interface Coverage {
  /** Lots with an active plan covering the date. */
  lots: { lot: string; planId: string; validFrom: string; validUntil: string }[];
  /** Lots of the network with no published timetable for the date: their buses are missing from the answer. */
  lotsWithoutTimetable: string[];
  /**
   * Lots whose timetable covers the date but runs no trip on it, so none of their buses is in the answer either. On a
   * weekday this is more likely a gap in the published timetable than a lot with no buses: UT4 (Espinho, south Gaia)
   * published no weekday trip for 21-31 Dec 2026, while UT5 switched to its school-holiday timetable.
   */
  lotsWithoutService: string[];
  /** Only when false: some lot's timetable ended before the date and stands in for one not published yet. */
  confirmed?: false;
}

/** Whether the trip's plan had ended by this service date, so that its times are not confirmed. */
export const standsIn = (t: Timetable, trip: GtfsTrip, day: number): boolean =>
  t.plans.some((p) => day > p.activeUntil && trip.serviceId.startsWith(`[${p.planId}][${p.agencyId}]`));

/** Which lots have a timetable on `day`; 400 DATE_OUTSIDE_TIMETABLE when none does. */
export function coverage(t: Timetable, day: number, allLots: string[]): Coverage {
  const covering = t.plans.filter((p) => day >= p.activeFrom && day <= (p.standInUntil ?? p.activeUntil));
  const lots = covering.map((p) => ({ lot: p.lot, planId: p.planId, validFrom: intToIso(p.activeFrom), validUntil: intToIso(p.activeUntil) }));
  if (lots.length === 0) {
    throw badRequest("DATE_OUTSIDE_TIMETABLE", `No UNIR timetable is published for ${intToIso(day)}.`, {
      plans: t.plans.map((p) => ({ lot: p.lot, validFrom: intToIso(p.activeFrom), validUntil: intToIso(p.activeUntil) })),
    });
  }
  const have = new Set(lots.map((l) => l.lot));
  const runs = (planId: string) => {
    for (const [sid, days] of t.serviceDates) if (days.has(day) && sid.startsWith(`[${planId}]`) && t.tripServices.has(sid)) return true;
    return false;
  };
  // A lot with two plans on the date runs if either does.
  const running = new Set(covering.filter((p) => runs(p.planId)).map((p) => p.lot));
  return {
    lots,
    lotsWithoutTimetable: allLots.filter((l) => !have.has(l)).sort(cmpLineNumber),
    lotsWithoutService: [...have].filter((l) => !running.has(l)).sort(cmpLineNumber),
    ...(covering.some((p) => day > p.activeUntil) ? { confirmed: false as const } : {}),
  };
}

/** "25:10:30" -> 90630; null if malformed. */
export function parseServiceTime(s: string): number | null {
  const m = /^(\d{1,3}):([0-5]\d):([0-5]\d)$/.exec(s.trim());
  return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : null;
}

/**
 * Streams CSV rows as objects. Fast path for lines without quotes, full RFC 4180 handling otherwise
 * (quoted fields, doubled quotes, embedded commas/newlines); BOM and CRLF tolerated.
 */
export function forEachRow(text: string | undefined, fn: (row: Record<string, string>) => void): void {
  if (!text) return;
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  let pos = 0;
  let header: string[] | null = null;
  while (pos < src.length) {
    let fields: string[];
    let nl = src.indexOf("\n", pos);
    if (nl === -1) nl = src.length;
    const line = src.slice(pos, nl).replace(/\r$/, "");
    if (!line.includes('"')) {
      fields = line.split(",");
      pos = nl + 1;
    } else {
      [fields, pos] = parseQuotedRecord(src, pos);
    }
    if (fields.length === 1 && fields[0] === "") continue;
    if (!header) {
      header = fields.map((h) => h.trim());
      continue;
    }
    const row: Record<string, string> = {};
    for (let i = 0; i < header.length; i++) row[header[i]!] = fields[i] ?? "";
    fn(row);
  }
}

function parseQuotedRecord(src: string, start: number): [string[], number] {
  const fields: string[] = [];
  let field = "";
  let quoted = false;
  let i = start;
  for (; i < src.length; i++) {
    const c = src[i]!;
    if (quoted) {
      if (c === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      fields.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i++;
      i++;
      break;
    } else field += c;
  }
  fields.push(field);
  return [fields, i];
}
