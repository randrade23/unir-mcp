import { cmp, cmpLineNumber } from "../lib/text.js";
import { runsFrom, type Timetable } from "./gtfs.js";
import type { Stop } from "./network-index.js";

export interface StopDirection {
  line: string;
  headsign: string;
}

/**
 * The (line, headsign) pairs departing from each stop, over trips that run on `day` (YYYYMMDD) or later.
 * Calls where the stop is the trip's last stop are left out: no bus departs from it.
 * This tells apart poles across the street from each other, which share a name and lines.
 */
export function stopDirections(t: Timetable, stops: Stop[], day: number): Map<string, StopDirection[]> {
  const out = new Map<string, StopDirection[]>();
  for (const s of stops) {
    const seen = new Map<string, StopDirection>();
    for (const { trip, index } of t.callsByStop.get(s.id) ?? []) {
      if (index === trip.stopTimes.length - 1 || !runsFrom(t, trip, day)) continue;
      seen.set(`${trip.line}|${trip.headsign}`, { line: trip.line, headsign: trip.headsign });
    }
    out.set(s.id, [...seen.values()].sort((a, b) => cmpLineNumber(a.line, b.line) || cmp(a.headsign, b.headsign)));
  }
  return out;
}
