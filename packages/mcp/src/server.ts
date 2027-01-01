import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { type ApiClient, ApiError } from "./api-client.js";
import { compactDepartures, compactStops } from "./compact.js";

const DATE_DESC = 'Service date: "YYYY-MM-DD", "today" or "tomorrow" (Portugal time). Defaults to today.';
const LINE_DESC = 'Line number, e.g. "5001" (unique across UNIR lots), or the hub line id, e.g. "[KJTOU]5001".';
const STOP_DESC = 'Stop id from find_stops: the pole code, e.g. "prg:mai:552" (a hub stop id like "106736" also works). Not a name.';
const TIME_DESC = 'Only from this time on, "HH:mm". Defaults to now when the date is today, else 00:00.';
const NOTICES_DESC = "notices: announcements such as a strike or a closure: tell the user; the buses listed may not run.";

function ok(data: unknown): CallToolResult {
  return { content: [{ type: "text", text: JSON.stringify(data) }] };
}

function fail(err: unknown): CallToolResult {
  if (err instanceof ApiError) {
    const details = err.details ? `\n${JSON.stringify(err.details)}` : "";
    return { isError: true, content: [{ type: "text", text: `${err.code}: ${err.message}${details}` }] };
  }
  return { isError: true, content: [{ type: "text", text: `ERROR: ${err instanceof Error ? err.message : String(err)}` }] };
}

async function run(fn: () => Promise<unknown>): Promise<CallToolResult> {
  try {
    return ok(await fn());
  } catch (err) {
    return fail(err);
  }
}

/**
 * Every tool this server offers. Read-only mode (`MCP_READONLY=1`) registers only the tools in this set, so a future tool
 * that changes anything must stay out of it. All current tools only read.
 */
export const READ_ONLY_TOOLS: ReadonlySet<string> = new Set([
  "find_stops",
  "find_lines",
  "get_line",
  "get_departures",
  "get_line_schedule",
  "get_trip",
  "get_vehicles",
  "plan_trip",
  "plan_trips",
  "get_alerts",
  "list_line_colors",
]);

export interface ServerOptions {
  /** Register only the read-only tools. */
  readOnly?: boolean;
  /** Tools allowed in read-only mode. Defaults to READ_ONLY_TOOLS; overridable for tests. */
  readOnlyTools?: ReadonlySet<string>;
}

export function createServer(api: ApiClient, options: ServerOptions = {}): McpServer {
  const server = new McpServer(
    { name: "unir", version: "0.1.0" },
    {
      instructions:
        "Tools for UNIR, the bus network of the Porto metropolitan area (Área Metropolitana do Porto), from the public TML Mobilidade hub. " +
        "Stops are identified by id, never by name: a stop id is the physical pole code (\"prg:mai:552\"); one pole can be served by " +
        "several UNIR lots (UT1–UT5) and its id covers all of them. Use find_stops to get ids from stop names (many names repeat, e.g. " +
        "\"Igreja\"), then pass ids to the other tools. near, from and to take a stop id, an exact stop name or \"lat,lon\", " +
        "never an address or other place name. Lines are identified by number (\"5001\"). Times are Portugal local time.",
    },
  );

  const register = ((name: string, ...rest: unknown[]) => {
    if (options.readOnly && !(options.readOnlyTools ?? READ_ONLY_TOOLS).has(name)) return undefined;
    return (server.registerTool as (...a: unknown[]) => unknown)(name, ...rest);
  }) as McpServer["registerTool"];


  register(
    "find_stops",
    {
      title: "Find UNIR stops",
      description:
        "Finds stops by name and/or near a point or a named stop, and returns their ids for the other tools. Each result is a physical stop with its id " +
        "(\"prg:xxx:n\"), name, locality, parish, municipality, coordinates, the lines serving it and the directions (line + headsign) " +
        "departing from it. Many names repeat across the network, and stops on opposite sides of a road share name and lines: use " +
        "locality/municipality and the directions to pick the right one. With near, results are within radius and sorted by distance, the named " +
        "stops first, and place shows the point used.",
      inputSchema: {
        query: z.string().optional().describe('Stop name or part of it, accents/case ignored (e.g. "Maia Igreja"). A stop id also works.'),
        municipality: z.string().optional().describe('Only stops in this municipality, e.g. "Matosinhos".'),
        near: z
          .string()
          .optional()
          .describe(
            '"lat,lon" (e.g. "41.1797,-8.6731"), a stop id or an exact stop name. No addresses or other place names. ' +
              "near is not a place search: a name used by stops far apart is STOP_AMBIGUOUS, with candidates.",
          ),
        radius: z.number().int().min(50).max(5000).optional().describe("Search radius in metres when near is given (default 500)."),
        limit: z.number().int().min(1).max(50).optional().describe("Max results (default 10)."),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    (a) => run(async () => compactStops(await api.get("/stops", { query: a.query, municipality: a.municipality, near: a.near, radius: a.radius, limit: a.limit }))),
  );

  register(
    "find_lines",
    {
      title: "Find UNIR lines",
      description:
        "Searches lines by number (\"5001\", or a prefix like \"50\"), by name (\"Sete Bicas\") or by a locality or municipality they serve (\"Póvoa de Varzim\"). " +
        "Returns number, full name, lot (UT1–UT5), colours, and the municipalities and localities served.",
      inputSchema: {
        query: z.string().optional().describe("Line number, part of its name, or a locality/municipality it serves."),
        municipality: z.string().optional().describe("Only lines serving this municipality."),
        limit: z.number().int().min(1).max(100).optional().describe("Max results (default 20)."),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    (a) => run(() => api.get("/lines", { query: a.query, municipality: a.municipality, limit: a.limit })),
  );

  register(
    "list_line_colors",
    {
      title: "UNIR line colours",
      description: "Every line's colour and text colour (\"#RRGGBB\", or null when the operator gives none), for drawing lines in a client. Not needed to answer a question.",
      inputSchema: {},
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    () => run(() => api.get("/line-colors")),
  );

  register(
    "get_line",
    {
      title: "UNIR line route",
      description:
        "Shows one line's directions (headsign) and, for each, the ordered stops with their ids, plus whether the direction runs on the " +
        "given date, how many trips it has that day, and the next date it runs. " +
        NOTICES_DESC,
      inputSchema: {
        line: z.string().describe(LINE_DESC),
        date: z.string().optional().describe(DATE_DESC),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    (a) => run(() => api.get(`/lines/${encodeURIComponent(a.line)}`, { date: a.date })),
  );

  register(
    "get_departures",
    {
      title: "Next buses at a UNIR stop",
      description:
        "Departures from one stop (all UNIR lots serving it), in time order: line, headsign, scheduled time and, for buses already on the " +
        "road, the live ETA, delay in minutes and vehicle. Rows without realtime are timetable only (the bus has no live data yet). Buses that " +
        "end their trip at this stop are not departures. timetable.lotsWithoutTimetable lists lots whose buses " +
        "are missing because they publish no timetable for the date, and timetable.lotsWithoutService lots whose timetable runs no trip " +
        "on it (on a weekday, likely a gap in the published timetable: say so). In any answer, timetable.confirmed: false means the last timetable has " +
        "ended and stands in for one not published yet: say the times are not confirmed. Future dates give the timetable. " +
        NOTICES_DESC,
      inputSchema: {
        stop: z.string().describe(STOP_DESC),
        date: z.string().optional().describe(DATE_DESC),
        after: z.string().optional().describe(TIME_DESC),
        line: z.string().optional().describe("Only this line. " + LINE_DESC),
        limit: z.number().int().min(1).max(100).optional().describe("Max departures (default 20)."),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    (a) =>
      run(async () =>
        compactDepartures(await api.get(`/stops/${encodeURIComponent(a.stop)}/departures`, { date: a.date, after: a.after, line: a.line, limit: a.limit })),
      ),
  );

  register(
    "get_line_schedule",
    {
      title: "UNIR line timetable",
      description:
        "A line's timetable for one day: per direction, every departure time from the first stop, or from the given stop, with the " +
        "arrival time at the end of the line. Answers \"when does the 5001 leave X on Saturday?\". " +
        NOTICES_DESC,
      inputSchema: {
        line: z.string().describe(LINE_DESC),
        date: z.string().optional().describe(DATE_DESC),
        direction: z.number().int().min(0).max(1).optional().describe("0 or 1, as in get_line. Default both."),
        stop: z.string().optional().describe("Times at this stop instead of the first. " + STOP_DESC),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    (a) => run(() => api.get(`/lines/${encodeURIComponent(a.line)}/schedule`, { date: a.date, direction: a.direction, stop: a.stop })),
  );

  register(
    "get_trip",
    {
      title: "One UNIR bus trip, stop by stop",
      description:
        "One trip (a single run of a line) from first to last stop: per stop the scheduled time and, while the bus is on the road, the " +
        "live ETA, delay and status (passed / next / upcoming; status is null without live data). Also the buses reporting this trip " +
        "(position, speed in km/h, fix age) and the bus the ETAs assign to it. Take tripId from get_departures or get_vehicles. A trip " +
        "that runs past midnight belongs to the service date it started on; asking for the next day finds it when that is unambiguous. " +
        NOTICES_DESC,
      inputSchema: {
        tripId: z.string().describe('Trip id as given by get_departures or get_vehicles, e.g. "[6SZUY][KJTOU]A-U:5001:0:1:0755".'),
        date: z.string().optional().describe(DATE_DESC),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    (a) => run(() => api.get(`/trips/${encodeURIComponent(a.tripId)}`, { date: a.date })),
  );

  register(
    "get_vehicles",
    {
      title: "UNIR buses on the road now",
      description:
        "Live buses of one line, or one bus by vehicle id: position, bearing, speed (km/h), fix time and age, trip, headsign, the stop the " +
        "bus last reported (it trails the bus: not its next stop) and the next stop with scheduled time, ETA and delay. Empty when no bus " +
        "of the line is on the road. Give line or vehicleId.",
      inputSchema: {
        line: z.string().optional().describe(LINE_DESC),
        vehicleId: z.string().optional().describe('Vehicle id, e.g. "[KJTOU]1-205" or the bare fleet number "1-205" if only one lot uses it.'),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    (a) => run(() => api.get("/vehicles", { line: a.line, vehicleId: a.vehicleId })),
  );

  const ENDPOINT_DESC =
    'A stop id from find_stops ("prg:mai:552"), an exact stop name or "lat,lon" (nearby stops within a short walk count too). No ' +
    "addresses or other place names. A name used by stops far apart is STOP_AMBIGUOUS, with the candidates and their ids.";

  register(
    "plan_trip",
    {
      title: "Plan a UNIR bus journey, with changes",
      description:
        "Journeys between two points on UNIR buses, changing buses where needed (at the same stop or by walking up to 400 m to " +
        "another), from the published timetables of every lot. Returns the best options leaving from the given time: none is beaten " +
        "on leaving later, arriving earlier and changing less at once. Each itinerary has leave/arrive times, duration, number of " +
        "buses and changes, total walk, and legs: walk legs (metres, minutes) and bus legs (line, headsign, lot, tripId, from/to stop " +
        "with ids, times, number of stops). From now on, buses already on the road are routed at their live times: a late bus " +
        "can still be caught and a change a delay breaks is replaced; their legs show scheduled and estimated times (itinerary " +
        "times are the estimates). Buses not yet on the road follow the timetable. backups: buses that leave before itineraries[backupFor] " +
        "but arrive later, which the itineraries hide, each with its best way on: worth taking if one comes first or that itinerary's " +
        "bus runs late. None uses an itinerary's own first bus, and each beats waiting for the next itinerary. " +
        "Changes allow at least 2 minutes; walking is 1.2 m/s on 1.3x the straight line. Only UNIR buses: " +
        "for trains use the CP tools, and Metro do Porto / STCP are not covered. timetable.lotsWithoutTimetable lists lots with no " +
        "timetable for the date and timetable.lotsWithoutService lots whose timetable runs no trip on it: their buses are left out (on a " +
        "weekday, likely a gap in the published timetable: say so, as a direct bus of that lot may be missing). " +
        NOTICES_DESC,
      inputSchema: {
        from: z.string().describe("Origin. " + ENDPOINT_DESC),
        to: z.string().describe("Destination. " + ENDPOINT_DESC),
        date: z.string().optional().describe(DATE_DESC),
        after: z.string().optional().describe('Leave from this time on, "HH:mm". Defaults to now when the date is today, else 00:00.'),
        maxTransfers: z.number().int().min(0).max(3).optional().describe("Most changes of bus (default 2; 0 = direct only)."),
        maxWalk: z.number().int().min(0).max(2000).optional().describe("Most metres (straight line) to walk to the first and from the last stop when from/to is \"lat,lon\" (default 800)."),
        limit: z.number().int().min(1).max(10).optional().describe("Max itineraries (default 5)."),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    (a) =>
      run(() =>
        api.get("/plan", { from: a.from, to: a.to, date: a.date, after: a.after, maxTransfers: a.maxTransfers, maxWalk: a.maxWalk, limit: a.limit }),
      ),
  );

  register(
    "plan_trips",
    {
      title: "Plan UNIR bus journeys from one origin to several destinations",
      description:
        "Like plan_trip, from one origin to up to 12 destinations in one call and one routing pass (the origin is resolved once; " +
        "calling plan_trip once per destination is slower). Use it to compare candidate destinations, e.g. the bus leg from a point to " +
        "several stations. Returns provider (\"unir\"), the resolved from, and results: one entry per destination, in the order given, " +
        "each with to (as given), destination (where it resolved), itineraries (the same itineraries as plan_trip, default 3 each) " +
        "and note when none was found. A destination that cannot be resolved (unknown place, no stop nearby, same stop as the origin) has " +
        "error {code, message} and empty itineraries; the others are unaffected. No backups: use plan_trip for those. Same rules as plan_trip: " +
        "UNIR buses only, live times from now on, timetable.lotsWithoutTimetable / lotsWithoutService. " +
        NOTICES_DESC,
      inputSchema: {
        from: z.string().describe("Origin. " + ENDPOINT_DESC),
        to: z.array(z.string()).min(1).max(12).describe("Destinations, 1 to 12, each as in plan_trip's to (stop id, stop name or \"lat,lon\"). Results come back in this order."),
        date: z.string().optional().describe(DATE_DESC),
        after: z.string().optional().describe('Leave from this time on, "HH:mm". Defaults to now when the date is today, else 00:00.'),
        maxTransfers: z.number().int().min(0).max(3).optional().describe("Most changes of bus (default 2; 0 = direct only)."),
        maxWalk: z.number().int().min(0).max(2000).optional().describe("Most metres (straight line) to walk to the first and from the last stop when from/to is \"lat,lon\" (default 800)."),
        limit: z.number().int().min(1).max(10).optional().describe("Max itineraries per destination (default 3)."),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    (a) =>
      run(() =>
        api.get("/plan-many", { from: a.from, to: a.to, date: a.date, after: a.after, maxTransfers: a.maxTransfers, maxWalk: a.maxWalk, limit: a.limit }),
      ),
  );

  register(
    "get_alerts",
    {
      title: "UNIR service alerts",
      description:
        "Current and upcoming service alerts (detours, delays, stops moved, extra or reduced service) published for UNIR, with title, " +
        "description, cause, effect, period, whether active now, lot, and the lines and stops (ids) concerned. Filter by line (alerts " +
        "naming it, plus alerts for its whole lot) or by stop (alerts naming it, or any line serving it). UNIR often publishes none. " +
        NOTICES_DESC,
      inputSchema: {
        line: z.string().optional().describe(LINE_DESC),
        stop: z.string().optional().describe(STOP_DESC),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    (a) => run(() => api.get("/alerts", { line: a.line, stop: a.stop })),
  );

  return server;
}
