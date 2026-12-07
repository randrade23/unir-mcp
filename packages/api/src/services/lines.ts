import { notFound } from "../lib/errors.js";
import { cmp } from "../lib/text.js";
import { dateToInt, headsignOf, type TimetableInfo } from "./departures.js";
import { coverage, type GtfsStore, type GtfsTrip, runsOn, type Timetable } from "./gtfs.js";
import { type Line, type NetworkIndex, resolveLineId } from "./network-index.js";
import type { NetworkService } from "./network.js";

export interface LineStop {
  sequence: number;
  /** Pole id ("prg:…"). */
  stopId: string;
  /** False when the hub's stop list does not have this pole (then name/locality are null). */
  known: boolean;
  name: string | null;
  locality: string | null;
  municipality: string | null;
  /** From the first stop, as published in the GTFS (shape_dist_traveled). */
  distance: number | null;
}

export interface LineDirection {
  patternId: string;
  direction: number;
  headsign: string;
  runsOnDate: boolean;
  tripsOnDate: number;
  firstServiceDate: string | null;
  lastServiceDate: string | null;
  nextServiceDate: string | null;
  stops: LineStop[];
}

export interface LineDetail {
  line: Line;
  date: string;
  timetable: TimetableInfo | null;
  directions: LineDirection[];
}

const intToDate = (n: number) => `${String(n).slice(0, 4)}-${String(n).slice(4, 6)}-${String(n).slice(6, 8)}`;

export class LineService {
  constructor(
    private readonly network: NetworkService,
    private readonly gtfs: GtfsStore,
  ) {}

  async detail(lineInput: string, date: string): Promise<LineDetail> {
    const index = await this.network.get();
    const line = resolveLineId(index, lineInput);
    const t = await this.gtfs.get();
    const day = dateToInt(date);

    const byPattern = new Map<string, GtfsTrip[]>();
    for (const trip of t.tripsByLine.get(line.id) ?? []) byPattern.set(trip.patternId, [...(byPattern.get(trip.patternId) ?? []), trip]);
    if (byPattern.size === 0) throw notFound("LINE_HAS_NO_TIMETABLE", `The published timetable has no trips for line ${line.id}.`);

    const directions: LineDirection[] = [];
    for (const [patternId, trips] of byPattern) {
      const dates = serviceDates(t, trips);
      const next = dates.find((d) => d >= day);
      directions.push({
        patternId,
        direction: trips[0]!.direction,
        headsign: headsignOf(trips),
        runsOnDate: trips.some((tr) => runsOn(t, tr, day)),
        tripsOnDate: trips.filter((tr) => runsOn(t, tr, day)).length,
        firstServiceDate: dates.length ? intToDate(dates[0]!) : null,
        lastServiceDate: dates.length ? intToDate(dates[dates.length - 1]!) : null,
        nextServiceDate: next !== undefined ? intToDate(next) : null,
        stops: pathStops(index, representative(trips)),
      });
    }
    directions.sort((a, b) => a.direction - b.direction || cmp(a.patternId, b.patternId));
    let cover: TimetableInfo | null = null;
    try {
      cover = coverage(t, day, [...new Set(index.lotByAgency.values())]);
    } catch {
      cover = null; // the route is still shown for dates outside the timetable
    }
    return { line, date, timetable: cover, directions };
  }
}

/** The stop list shown for a pattern: its trip with the most stops; ties go to the smallest trip id. */
export function representative(trips: GtfsTrip[]): GtfsTrip {
  return [...trips].sort((a, b) => b.stopTimes.length - a.stopTimes.length || cmp(a.id, b.id))[0]!;
}

function serviceDates(t: Timetable, trips: GtfsTrip[]): number[] {
  const all = new Set<number>();
  for (const sid of new Set(trips.map((tr) => tr.serviceId))) for (const d of t.serviceDates.get(sid) ?? []) all.add(d);
  return [...all].sort((a, b) => a - b);
}

function pathStops(index: NetworkIndex, trip: GtfsTrip): LineStop[] {
  return trip.stopTimes.map((st) => {
    const s = index.stopById.get(st.stopId);
    return {
      sequence: st.sequence,
      stopId: st.stopId,
      known: !!s,
      name: s?.name ?? null,
      locality: s?.locality ?? null,
      municipality: s?.municipality ?? null,
      distance: st.distance,
    };
  });
}
