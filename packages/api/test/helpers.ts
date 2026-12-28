import { strToU8, zipSync } from "fflate";
import { HubClient } from "../src/hub/client.js";
import type { HubEta, HubPlan, HubVehiclePosition } from "../src/hub/types.js";
import { AGENCIES, DETOUR, LINES, STOPS } from "./network-data.js";

/** Monday 2026-12-07 08:00 in Lisbon (WET = UTC). 2026-12-08 is a public holiday. */
export const NOW = Date.parse("2026-12-07T08:00:00Z");
export const at = (hhmm: string, day = "2026-12-07") => Date.parse(`${day}T${hhmm}:00Z`);

const csv = (rows: string[][]) => rows.map((r) => r.join(",")).join("\n") + "\n";

/**
 * Two synthetic lot plans on the poles of network-data.ts:
 * - UT1 (KONE1, plan PLAN1): calendar.txt weekday/Saturday services, swapped on the 8 Dec holiday by calendar_dates;
 *   line 1001 incl. a trip past midnight; line 1012 one way through Alvora (Igreja), the other way ending there.
 * - UT2 (2TWO2, plan PLAN2): calendar.txt only; line 2001 through Alvora (Igreja), the pole UT1 also serves.
 */
export const PLAN_FILES: Record<string, Record<string, string>> = {
  "PLAN1": {
    "calendar.txt": csv([
      ["service_id", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday", "start_date", "end_date"],
      ["WK", "1", "1", "1", "1", "1", "0", "0", "20260901", "20270831"],
      ["SA", "0", "0", "0", "0", "0", "1", "0", "20260901", "20270831"],
    ]),
    "calendar_dates.txt": csv([
      ["service_id", "date", "exception_type"],
      ["WK", "20261208", "2"],
      ["SA", "20261208", "1"],
    ]),
    "routes.txt": csv([
      ["route_id", "route_short_name", "route_long_name"],
      ["ln:1001:0", "1001", "Pescadores - Cinco Fontes"],
      ["ln:1012:0", "1012", "Castêlo de Alvora - Cinco Fontes"],
    ]),
    "trips.txt": csv([
      ["route_id", "service_id", "trip_id", "trip_headsign", "trip_short_name", "direction_id", "shape_id", "pattern_id"],
      ["ln:1001:0", "WK", "WK:1001:0:1:0755", "Cinco Fontes (Metro)", "1001", "0", "rt:1001:0:1", "rt:1001:0:1"],
      ["ln:1001:0", "WK", "WK:1001:0:1:2350", "Cinco Fontes (Metro)", "1001", "0", "rt:1001:0:1", "rt:1001:0:1"],
      ["ln:1001:0", "SA", "SA:1001:0:1:0900", "Cinco Fontes (Metro)", "1001", "0", "rt:1001:0:1", "rt:1001:0:1"],
      ["ln:1012:0", "WK", "WK:1012:0:2:0700", "Cinco Fontes (via Alvora)", "1012", "1", "rt:1012:0:2", "rt:1012:0:2"],
      ["ln:1012:0", "WK", "WK:1012:0:1:0730", "Castêlo de Alvora", "1012", "0", "rt:1012:0:1", "rt:1012:0:1"],
    ]),
    "stop_times.txt": csv([
      ["trip_id", "arrival_time", "departure_time", "stop_id", "stop_sequence", "shape_dist_traveled"],
      ["WK:1001:0:1:0755", "07:55:00", "07:55:00", "prg:mar:50", "1", "0.0"],
      ["WK:1001:0:1:0755", "07:58:00", "07:58:00", "prg:mar:20", "2", "0.2"],
      ["WK:1001:0:1:0755", "08:30:00", "08:30:00", "prg:mar:30", "3", "9.1"],
      ["WK:1001:0:1:0755", "08:50:00", "08:50:00", "prg:mar:40", "4", "14.0"],
      ["WK:1001:0:1:2350", "23:50:00", "23:50:00", "prg:mar:50", "1", "0.0"],
      ["WK:1001:0:1:2350", "23:55:00", "23:55:00", "prg:mar:20", "2", "0.2"],
      ["WK:1001:0:1:2350", "24:10:00", "24:10:00", "prg:mar:30", "3", "9.1"],
      ["WK:1001:0:1:2350", "24:30:00", "24:30:00", "prg:mar:40", "4", "14.0"],
      ["SA:1001:0:1:0900", "09:00:00", "09:00:00", "prg:mar:50", "1", "0.0"],
      ["SA:1001:0:1:0900", "09:03:00", "09:03:00", "prg:mar:20", "2", "0.2"],
      ["SA:1001:0:1:0900", "09:35:00", "09:35:00", "prg:mar:30", "3", "9.1"],
      ["SA:1001:0:1:0900", "09:55:00", "09:55:00", "prg:mar:40", "4", "14.0"],
      ["WK:1012:0:2:0700", "07:00:00", "07:00:00", "prg:alv:2", "1", "0.0"],
      ["WK:1012:0:2:0700", "07:14:00", "07:14:00", "prg:alv:1", "2", "3.5"],
      ["WK:1012:0:2:0700", "08:00:00", "08:00:00", "prg:mar:40", "3", "12.0"],
      ["WK:1012:0:1:0730", "07:30:00", "07:30:00", "prg:mar:40", "1", "0.0"],
      ["WK:1012:0:1:0730", "08:05:00", "08:05:00", "prg:alv:1", "2", "8.5"],
    ]),
  },
  PLAN2: {
    "calendar.txt": csv([
      ["service_id", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday", "start_date", "end_date"],
      ["4200", "1", "1", "1", "1", "1", "0", "0", "20261101", "20261231"],
    ]),
    "routes.txt": csv([
      ["route_id", "route_short_name", "route_long_name"],
      ["ln:2001:0", "2001", "Alvora - Vale Novo"],
    ]),
    "trips.txt": csv([
      ["route_id", "service_id", "trip_id", "trip_headsign", "trip_short_name", "direction_id", "shape_id", "pattern_id"],
      ["ln:2001:0", "4200", "4200:2001:0:2:0800", "Vale Novo (via Alvora)", "2001", "1", "rt:2001:0:2", "rt:2001:0:2"],
    ]),
    "stop_times.txt": csv([
      ["trip_id", "arrival_time", "departure_time", "stop_id", "stop_sequence", "shape_dist_traveled"],
      ["4200:2001:0:2:0800", "08:00:00", "08:00:00", "prg:alv:2", "1", "0.0"],
      ["4200:2001:0:2:0800", "08:12:00", "08:12:00", "prg:alv:1", "2", "2.0"],
      ["4200:2001:0:2:0800", "08:40:00", "08:40:00", "prg:mar:40", "3", "15.0"],
    ]),
  },
};

/**
 * A UT3 plan (OTRE3, PLANR) for the trip planner, weekdays only, on the same poles. Served only when a test passes
 * PLANNER_PLANS as the plan list. From Cruzeiro (prg:mar:10) to Castêlo de Alvora (prg:alv:2):
 * - 9104 goes direct but slowly: 07:50 -> 10:30.
 * - 9101 to Cruzeiro do Mar (prg:mar:30), change to 9102 to Cinco Fontes (prg:mar:40), walk 233 m to Parque do
 *   Moinho (prg:mar:41), take 9103: 08:00 -> 09:40, and an hour-later copy 08:30 -> 10:10.
 * - A last 9101 at 23:00, whose only onward bus is the next morning's.
 * On Thursday 2026-12-10 only (service B), an evening with backups, from Cruzeiro to Castêlo de Alvora:
 * - 9201 direct, quick: 18:43 -> 18:50, and 19:08 -> 19:15. The best options. The 18:43 starts at Escola Nova
 *   (prg:mar:11, 141 m away) at 18:41: one waits for it at Cruzeiro rather than walking there to leave earlier. It
 *   calls at Vale da Fonte at 18:46, where a backup could change onto it: no backup, as it is the same late bus.
 * - 9202 leaves earlier but is slower: 18:35 -> 18:58, or change at Vale da Fonte (prg:mar:20) to 9204: -> 18:52.
 *   Hidden by the 18:43, which leaves later and arrives earlier, but worth taking if that one runs late. It too calls
 *   at Escola Nova first (18:33), where nobody should be sent to catch it.
 * - 9205 leaves even earlier and is slower still, 18:33 -> 18:59: still before the 19:08 gets there, so a backup too.
 * - 9203 leaves earliest and arrives last, 18:31 -> 19:30: waiting for the 19:08 gets there first, so it is no backup.
 */
const stopTimes = (trip: string, calls: [string, string][]) => calls.map(([hhmm, stop], i) => [trip, `${hhmm}:00`, `${hhmm}:00`, stop, String(i + 1), ""]);
PLAN_FILES.PLANR = {
  "calendar.txt": csv([
    ["service_id", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday", "start_date", "end_date"],
    ["W", "1", "1", "1", "1", "1", "0", "0", "20261201", "20261231"],
  ]),
  "calendar_dates.txt": csv([
    ["service_id", "date", "exception_type"],
    ["B", "20261210", "1"],
  ]),
  "routes.txt": csv([
    ["route_id", "route_short_name", "route_long_name"],
    ...["9101", "9102", "9103", "9104", "9201", "9202", "9203", "9204", "9205"].map((l) => [`ln:${l}`, l, `Test ${l}`]),
  ]),
  "trips.txt": csv([
    ["route_id", "service_id", "trip_id", "trip_headsign", "trip_short_name", "direction_id", "shape_id", "pattern_id"],
    ["ln:9101", "W", "W:9101:0800", "Cruzeiro do Mar", "9101", "0", "p9101", "p9101"],
    ["ln:9101", "W", "W:9101:0830", "Cruzeiro do Mar", "9101", "0", "p9101", "p9101"],
    ["ln:9101", "W", "W:9101:2300", "Cruzeiro do Mar", "9101", "0", "p9101", "p9101"],
    ["ln:9102", "W", "W:9102:0845", "Alvora", "9102", "0", "p9102", "p9102"],
    ["ln:9102", "W", "W:9102:0915", "Alvora", "9102", "0", "p9102", "p9102"],
    ["ln:9103", "W", "W:9103:0910", "Castêlo de Alvora", "9103", "0", "p9103", "p9103"],
    ["ln:9103", "W", "W:9103:0940", "Castêlo de Alvora", "9103", "0", "p9103", "p9103"],
    ["ln:9104", "W", "W:9104:0750", "Castêlo de Alvora", "9104", "0", "p9104", "p9104"],
    ["ln:9201", "B", "B:9201:1843", "Castêlo de Alvora", "9201", "0", "p9201", "p9201"],
    ["ln:9201", "B", "B:9201:1908", "Castêlo de Alvora", "9201", "0", "p9201", "p9201"],
    ["ln:9202", "B", "B:9202:1835", "Castêlo de Alvora", "9202", "0", "p9202", "p9202"],
    ["ln:9203", "B", "B:9203:1831", "Castêlo de Alvora", "9203", "0", "p9203", "p9203"],
    ["ln:9204", "B", "B:9204:1844", "Castêlo de Alvora", "9204", "0", "p9204", "p9204"],
    ["ln:9205", "B", "B:9205:1833", "Castêlo de Alvora", "9205", "0", "p9205", "p9205"],
  ]),
  "stop_times.txt": csv([
    ["trip_id", "arrival_time", "departure_time", "stop_id", "stop_sequence", "shape_dist_traveled"],
    ...stopTimes("W:9101:0800", [["08:00", "prg:mar:10"], ["08:10", "prg:mar:20"], ["08:40", "prg:mar:30"]]),
    ...stopTimes("W:9101:0830", [["08:30", "prg:mar:10"], ["08:40", "prg:mar:20"], ["09:10", "prg:mar:30"]]),
    ...stopTimes("W:9101:2300", [["23:00", "prg:mar:10"], ["23:10", "prg:mar:20"], ["23:40", "prg:mar:30"]]),
    ...stopTimes("W:9102:0845", [["08:45", "prg:mar:30"], ["09:00", "prg:mar:40"], ["09:20", "prg:alv:1"]]),
    ...stopTimes("W:9102:0915", [["09:15", "prg:mar:30"], ["09:30", "prg:mar:40"], ["09:50", "prg:alv:1"]]),
    ...stopTimes("W:9103:0910", [["09:10", "prg:mar:41"], ["09:40", "prg:alv:2"]]),
    ...stopTimes("W:9103:0940", [["09:40", "prg:mar:41"], ["10:10", "prg:alv:2"]]),
    ...stopTimes("W:9104:0750", [["07:50", "prg:mar:10"], ["08:30", "prg:mar:20"], ["10:30", "prg:alv:2"]]),
    ...stopTimes("B:9201:1843", [["18:41", "prg:mar:11"], ["18:43", "prg:mar:10"], ["18:46", "prg:mar:20"], ["18:50", "prg:alv:2"]]),
    ...stopTimes("B:9201:1908", [["19:08", "prg:mar:10"], ["19:15", "prg:alv:2"]]),
    ...stopTimes("B:9202:1835", [["18:33", "prg:mar:11"], ["18:35", "prg:mar:10"], ["18:40", "prg:mar:20"], ["18:58", "prg:alv:2"]]),
    ...stopTimes("B:9203:1831", [["18:31", "prg:mar:10"], ["19:30", "prg:alv:2"]]),
    ...stopTimes("B:9204:1844", [["18:44", "prg:mar:20"], ["18:52", "prg:alv:2"]]),
    ...stopTimes("B:9205:1833", [["18:33", "prg:mar:10"], ["18:59", "prg:alv:2"]]),
  ]),
};

export const PLANS: HubPlan[] = [
  plan("PLAN1", "KONE1", "UT1", 20261201, 20261231, true),
  plan("PLAN2", "2TWO2", "UT2", 20261111, 20261231, true),
  plan("OLD01", "KONE1", "UT1", 20260724, 20261130, false), // inactive: never loaded
];

/** Only the planner test plan (UT3), so the other lots have no timetable. */
export const PLANNER_PLANS: HubPlan[] = [plan("PLANR", "OTRE3", "UT3", 20261201, 20261231, true)];

function plan(id: string, agency: string, code: string, from: number, until: number, active: boolean): HubPlan {
  return {
    _id: id,
    agency_id: agency,
    agency_code: code,
    active_from: from,
    active_until: until,
    is_active: active,
    hash: id,
    operation_gtfs_normalized_url: `https://storage.test/plans/${id}.zip?sig=x`,
  };
}

export const eta = (trip: string, stop: string, seq: number, hhmm: string, vehicle = "1-100"): HubEta => ({
  trip_id: trip,
  vehicle_id: vehicle,
  stop_id: stop,
  stop_name: "",
  stop_sequence: seq,
  eta_seconds: (at(hhmm) - NOW) / 1000,
  eta_at: at(hhmm),
});

/** Live ETAs at NOW. */
export const ETAS: HubEta[] = [
  // 1001 07:55 is 3 min late at Cruzeiro do Mar (hub stop 100030, seq 3).
  eta("[PLAN1][KONE1]WK:1001:0:1:0755", "100030", 3, "08:33", "1-205"),
  eta("[PLAN1][KONE1]WK:1001:0:1:0755", "100060", 4, "08:53", "1-205"),
  // A UT2 trip whose ETA names UT1's record (100001) of the shared Alvora (Igreja) pole: must still match.
  eta("[PLAN2][2TWO2]4200:2001:0:2:0800", "100001", 2, "08:15", "13613"),
  // A trip the timetable doesn't have: reported as unmatched, never merged.
  eta("[PLAN1][KONE1]WK:9999:0:1:0800", "100030", 5, "08:20", "1-999"),
];

const pos = (vehicle: string, agency: string, trip: string, route: string, stop: string, ageS: number, speed: number | null = 30): HubVehiclePosition => ({
  vehicle_id: vehicle,
  agency_id: agency,
  trip_id: trip,
  pattern_id: null,
  route_id: null,
  route_short_name: route,
  direction_id: "0",
  stop_id: stop,
  latitude: 41.2,
  longitude: -8.6,
  bearing: 90,
  speed,
  current_status: null,
  operational_date: 20261207,
  created_at: NOW - ageS * 1000,
  received_at: NOW,
});

/** Live positions at NOW. */
export const POSITIONS: HubVehiclePosition[] = [
  pos("[KONE1]1-205", "KONE1", "[PLAN1][KONE1]WK:1001:0:1:0755", "1001", "prg:mar:20", 20),
  // prg:alv:2 is a known pole, but UT2 has no hub record of it: pole yes, hubStopId null.
  pos("[2TWO2]13613", "2TWO2", "[PLAN2][2TWO2]4200:2001:0:2:0800", "2001", "prg:alv:2", 5),
  // Same fleet number as UT1's 1-205, and a second vehicle on the same 2001 trip.
  pos("[2TWO2]1-205", "2TWO2", "[PLAN2][2TWO2]4200:2001:0:2:0800", "2001", "prg:alv:2", 8, null),
  // A trip the timetable does not have, at a pole the hub does not know.
  pos("[KONE1]1-999", "KONE1", "[PLAN1][KONE1]WK:9999:0:1:0800", "1001", "prg:xxx:1", 40),
];

const HTML_404 = "<!DOCTYPE html><html><head><title>GO | 404 Not Found</title></head></html>";

const NETWORK: Record<string, unknown> = {
  "/53JAZ/agencies": AGENCIES,
  "/53JAZ/network/stops": STOPS,
  "/53JAZ/network/lines": LINES,
};

/**
 * A HubClient whose fetch serves the made-up network and plans; unknown paths get the hub's HTML 404.
 * `extra` answers a path with its value, or with what a function returns for the request URL.
 */
export function fixtureHub(extra: Record<string, unknown> = {}): { hub: HubClient; calls: string[] } {
  const calls: string[] = [];
  const json = (d: unknown) => Response.json({ data: d, error: null, status_code: "200", generated_at: null, timestamp: 0 });
  const fetchImpl = (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    if (url.host === "storage.test") {
      const id = url.pathname.replace(/^\/plans\/|\.zip$/g, "");
      const files = PLAN_FILES[id];
      if (!files) return new Response("no", { status: 403 });
      return new Response(zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)]))));
    }
    const path = decodeURIComponent(url.pathname.replace(/^\/hub\/api\/v1/, ""));
    calls.push(path + url.search);
    if (path in extra) {
      const answer = extra[path];
      return json(typeof answer === "function" ? (answer as (u: URL) => unknown)(url) : answer);
    }
    if (path === "/53JAZ/plans") return json(PLANS);
    if (path === "/53JAZ/eta") return json(ETAS);
    if (path === "/53JAZ/vehicles/positions") return json(POSITIONS);
    const records = NETWORK[path];
    if (!records) return new Response(HTML_404, { status: 404, headers: { "content-type": "text/html" } });
    return json(records);
  }) as typeof fetch;
  return { hub: new HubClient({ fetchImpl }), calls };
}

/** The hub with the DETOUR's two lots (see network-data.ts) on top of the base network. `edit` changes their plan files. */
export function detourHub(edit: (files: typeof DETOUR.planFiles) => void = () => {}): ReturnType<typeof fixtureHub> {
  const files = structuredClone(DETOUR.planFiles);
  edit(files);
  Object.assign(PLAN_FILES, files);
  return fixtureHub({
    "/53JAZ/plans": DETOUR.plans,
    "/53JAZ/eta": [],
    "/53JAZ/network/stops": [...STOPS, ...DETOUR.stops],
    "/53JAZ/network/lines": [...LINES, ...DETOUR.lines],
  });
}
