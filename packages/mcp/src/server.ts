import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { type ApiClient, ApiError } from "./api-client.js";

const DATE_DESC = 'Service date: "YYYY-MM-DD", "today" or "tomorrow" (Portugal time). Defaults to today.';
const LINE_DESC = 'Line number, e.g. "5001" (unique across UNIR lots), or the hub line id, e.g. "[KJTOU]5001".';
const STOP_DESC = 'Stop id from find_stops: the pole code, e.g. "prg:mai:552" (a hub stop id like "106736" also works). Not a name.';
const TIME_DESC = 'Only from this time on, "HH:mm". Defaults to now when the date is today, else 00:00.';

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

export function createServer(api: ApiClient): McpServer {
  const server = new McpServer(
    { name: "unir", version: "0.1.0" },
    {
      instructions:
        "Tools for UNIR, the bus network of the Porto metropolitan area (Área Metropolitana do Porto), from the public TML Mobilidade hub. " +
        "Stops are identified by id, never by name: a stop id is the physical pole code (\"prg:mai:552\"); one pole can be served by " +
        "several UNIR lots (UT1–UT5) and its id covers all of them. Use find_stops to get ids from names or places (many names repeat, e.g. " +
        "\"Igreja\"), then pass ids to the other tools. Lines are identified by number (\"5001\"). Times are Portugal local time.",
    },
  );

  server.registerTool(
    "find_stops",
    {
      title: "Find UNIR stops",
      description:
        "Finds stops by name and/or near a location, and returns their ids for the other tools. Each result is a physical stop with its id " +
        "(\"prg:xxx:n\"), name, locality, parish, municipality, coordinates, the lines serving it and the directions (line + headsign) " +
        "departing from it. Many names repeat across the network, and stops on opposite sides of a road share name and lines: use " +
        "locality/municipality and the directions to pick the right one. With near, results are within radius and sorted by distance; when near is a place " +
        "name it is geocoded, and the response shows the place used (place) and other matches (otherPlaces); pass \"lat,lon\" to be exact.",
      inputSchema: {
        query: z.string().optional().describe('Stop name or part of it, accents/case ignored (e.g. "Maia Igreja"). A stop id also works.'),
        municipality: z.string().optional().describe('Only stops in this municipality, e.g. "Matosinhos".'),
        near: z.string().optional().describe('"lat,lon" (e.g. "41.1797,-8.6731") or a place/address in the UNIR area (e.g. "Hospital Pedro Hispano").'),
        radius: z.number().int().min(50).max(5000).optional().describe("Search radius in metres when near is given (default 500)."),
        limit: z.number().int().min(1).max(50).optional().describe("Max results (default 10)."),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    (a) => run(() => api.get("/stops", { query: a.query, municipality: a.municipality, near: a.near, radius: a.radius, limit: a.limit })),
  );

  server.registerTool(
    "find_lines",
    {
      title: "Find UNIR lines",
      description:
        "Searches lines by number (\"5001\", or a prefix like \"50\"), by name (\"Sete Bicas\") or by a place they serve (\"Póvoa de Varzim\"). " +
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

  server.registerTool(
    "get_line",
    {
      title: "UNIR line route",
      description:
        "Shows one line's directions (headsign) and, for each, the ordered stops with their ids, plus whether the direction runs on the " +
        "given date, how many trips it has that day, and the next date it runs.",
      inputSchema: {
        line: z.string().describe(LINE_DESC),
        date: z.string().optional().describe(DATE_DESC),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    (a) => run(() => api.get(`/lines/${encodeURIComponent(a.line)}`, { date: a.date })),
  );

  server.registerTool(
    "get_departures",
    {
      title: "Next buses at a UNIR stop",
      description:
        "Departures from one stop (all UNIR lots serving it), in time order: line, headsign, scheduled time and, for buses already on the " +
        "road, the live ETA, delay in minutes and vehicle. realtime=false rows are timetable only (the bus has no live data yet). Buses that " +
        "end their trip at this stop are not departures (counted in arrivalsOnly). timetable.lotsWithoutTimetable lists lots whose buses " +
        "are missing because they publish no timetable for the date. Future dates give the timetable.",
      inputSchema: {
        stop: z.string().describe(STOP_DESC),
        date: z.string().optional().describe(DATE_DESC),
        after: z.string().optional().describe(TIME_DESC),
        line: z.string().optional().describe("Only this line. " + LINE_DESC),
        limit: z.number().int().min(1).max(100).optional().describe("Max departures (default 20)."),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    (a) => run(() => api.get(`/stops/${encodeURIComponent(a.stop)}/departures`, { date: a.date, after: a.after, line: a.line, limit: a.limit })),
  );

  server.registerTool(
    "get_line_schedule",
    {
      title: "UNIR line timetable",
      description:
        "A line's timetable for one day: per direction, every departure time from the first stop, or from the given stop, with the " +
        "arrival time at the end of the line. Answers \"when does the 5001 leave X on Saturday?\".",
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

  server.registerTool(
    "get_trip",
    {
      title: "One UNIR bus trip, stop by stop",
      description:
        "One trip (a single run of a line) from first to last stop: per stop the scheduled time and, while the bus is on the road, the " +
        "live ETA, delay and status (passed / next / upcoming; status is null without live data). Also the buses reporting this trip " +
        "(position, speed in km/h, fix age) and the bus the ETAs assign to it. Take tripId from get_departures or get_vehicles. A trip " +
        "that runs past midnight belongs to the service date it started on; asking for the next day finds it when that is unambiguous.",
      inputSchema: {
        tripId: z.string().describe('Trip id as given by get_departures or get_vehicles, e.g. "[6SZUY][KJTOU]A-U:5001:0:1:0755".'),
        date: z.string().optional().describe(DATE_DESC),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    (a) => run(() => api.get(`/trips/${encodeURIComponent(a.tripId)}`, { date: a.date })),
  );

  server.registerTool(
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

  return server;
}
