import { notFound } from "../lib/errors.js";
import { cmp } from "../lib/text.js";
import type { Line, NetworkIndex } from "./network-index.js";
import { resolveLineId } from "./network-index.js";
import type { NetworkService } from "./network.js";
import { dateToInt, intToDate, patternForDate, type PatternStore, serviceDates } from "./patterns.js";

export interface LineStop {
  sequence: number;
  /** Pole id ("prg:…"); null only if the hub stop is not in the stop list. */
  stopId: string | null;
  hubStopId: string;
  name: string | null;
  locality: string | null;
  municipality: string | null;
  distanceM: number;
  pickup: boolean;
  dropOff: boolean;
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
  directions: LineDirection[];
  /** Patterns listed on the line that the hub does not publish. */
  unavailablePatterns: string[];
}

export class LineService {
  constructor(
    private readonly network: NetworkService,
    private readonly patterns: PatternStore,
  ) {}

  async detail(lineInput: string, date: string): Promise<LineDetail> {
    const index = await this.network.get();
    const line = resolveLineId(index, lineInput);
    const day = dateToInt(date);
    const fetched = await Promise.all(line.patternIds.map(async (id) => [id, await this.patterns.get(id)] as const));
    const directions: LineDirection[] = [];
    const unavailablePatterns: string[] = [];
    for (const [patternId, versions] of fetched) {
      const pick = patternForDate(versions, date);
      if (!pick) {
        unavailablePatterns.push(patternId);
        continue;
      }
      const dates = serviceDates(versions);
      const next = dates.find((d) => d >= day);
      directions.push({
        patternId,
        direction: Number(pick.version.direction_id),
        headsign: pick.version.headsign,
        runsOnDate: pick.runsOnDate,
        tripsOnDate: pick.trips.length,
        firstServiceDate: dates.length ? intToDate(dates[0]!) : null,
        lastServiceDate: dates.length ? intToDate(dates[dates.length - 1]!) : null,
        nextServiceDate: next ? intToDate(next) : null,
        stops: pathStops(index, pick.version.path),
      });
    }
    if (directions.length === 0) throw notFound("LINE_HAS_NO_PATTERNS", `The hub has no route data for line ${line.id}.`);
    directions.sort((a, b) => a.direction - b.direction || cmp(a.patternId, b.patternId));
    return { line, date, directions, unavailablePatterns };
  }
}

function pathStops(index: NetworkIndex, path: { stop_id: string; stop_sequence: number; distance: number; allow_pickup: boolean; allow_drop_off: boolean }[]): LineStop[] {
  return [...path]
    .sort((a, b) => a.stop_sequence - b.stop_sequence)
    .map((p) => {
      const poleId = index.hubStopToStop.get(p.stop_id) ?? null;
      const s = poleId ? index.stopById.get(poleId) : undefined;
      return {
        sequence: p.stop_sequence,
        stopId: poleId,
        hubStopId: p.stop_id,
        name: s?.name ?? null,
        locality: s?.locality ?? null,
        municipality: s?.municipality ?? null,
        distanceM: Math.round(p.distance),
        pickup: p.allow_pickup,
        dropOff: p.allow_drop_off,
      };
    });
}
