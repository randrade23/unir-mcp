/**
 * Compact stop and departure results: the reader is a language model, which pays for every character. Leaves out the
 * hub's internal ids and display details, and per-row fields that are null or false. Top-level flags (truncated,
 * realtimeAvailable) stay as they are.
 */

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const map = (v: unknown, fn: (o: Json) => Json): unknown => (Array.isArray(v) ? v.map((x) => (isObject(x) ? fn(x) : x)) : v);

const omit = (o: Json, keys: ReadonlySet<string>): Json => Object.fromEntries(Object.entries(o).filter(([k]) => !keys.has(k)));
const noNulls = (o: Json): Json => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null));

const STOP_DROPPED = new Set(["district"]);
const LOT_DROPPED = new Set(["hubStopId", "agencyId"]);
const ROW_DROPPED = new Set(["lineName", "color", "direction", "patternId", "hubStopId", "stopSequence"]);
/** Counts and lists about the data's upkeep, not about the buses. */
const BOARD_DROPPED = new Set(["unreliableEtasIgnored", "arrivalsOnly", "unmatchedRealtime"]);
const TIMETABLE_DROPPED = new Set(["lots", "version", "publishedAt"]);

/** A stop, without the district, its nulls and the usual "active" status. */
function stop(s: Json): Json {
  const out = noNulls(omit(s, STOP_DROPPED));
  if (out.status === "active") delete out.status;
  return out;
}

/** `GET /stops`: the lots that serve a stop say nothing its lines don't. */
export function compactStops(result: unknown): unknown {
  if (!isObject(result)) return result;
  return { ...result, stops: map(result.stops, (s) => stop(omit(s, new Set(["lots"])))) };
}

function row(r: Json): Json {
  const out = noNulls(omit(r, ROW_DROPPED));
  if (out.realtime === false) delete out.realtime;
  if (out.uncertain === false) delete out.uncertain;
  return out;
}

/** `GET /stops/:id/departures`. A stop's lots keep their names: they say which lots publish no timetable. */
export function compactDepartures(board: unknown): unknown {
  if (!isObject(board)) return board;
  const out = omit(board, BOARD_DROPPED);
  if (isObject(out.stop)) {
    const at = stop(out.stop);
    if (Array.isArray(at.lots)) at.lots = map(at.lots, (l) => omit(l, LOT_DROPPED));
    out.stop = at;
  }
  if (isObject(out.timetable)) out.timetable = noNulls(omit(out.timetable, TIMETABLE_DROPPED));
  if (out.notSeenOnRoad === 0) delete out.notSeenOnRoad;
  out.departures = map(out.departures, row);
  return out;
}
