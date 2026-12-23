import { readFileSync } from "node:fs";
import { strToU8, zipSync } from "fflate";
import { HubClient } from "../src/hub/client.js";
import type { HubEnvelope, HubEta, HubPlan, HubVehiclePosition } from "../src/hub/types.js";

export const fixture = <T>(name: string): T => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8")) as T;
export const data = <T>(name: string): T => fixture<HubEnvelope<T>>(name).data;

/** Monday 2026-12-07 08:00 in Lisbon (WET = UTC). 2026-12-08 is a public holiday. */
export const NOW = Date.parse("2026-12-07T08:00:00Z");
export const at = (hhmm: string, day = "2026-12-07") => Date.parse(`${day}T${hhmm}:00Z`);

const csv = (rows: string[][]) => rows.map((r) => r.join(",")).join("\n") + "\n";

/**
 * Two synthetic lot plans on real poles from the stop fixture:
 * - UT1 (KJTOU, plan 6SZUY): calendar.txt weekday/Saturday services, swapped on the 8 Dec holiday by calendar_dates;
 *   line 5001 incl. a trip past midnight; line 6012 one way through Maia (Igreja), the other way ending there.
 * - UT2 (1H6XC, plan FR6KW): calendar.txt only; line 7001 through Maia (Igreja), the pole UT1 also serves.
 */
export const PLAN_FILES: Record<string, Record<string, string>> = {
  "6SZUY": {
    "calendar.txt": csv([
      ["service_id", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday", "start_date", "end_date"],
      ["A-U", "1", "1", "1", "1", "1", "0", "0", "20260901", "20270831"],
      ["A-S", "0", "0", "0", "0", "0", "1", "0", "20260901", "20270831"],
    ]),
    "calendar_dates.txt": csv([
      ["service_id", "date", "exception_type"],
      ["A-U", "20261208", "2"],
      ["A-S", "20261208", "1"],
    ]),
    "routes.txt": csv([
      ["route_id", "route_short_name", "route_long_name"],
      ["ln:5001:0", "5001", "Perafita - Sete Bicas"],
      ["ln:6012:0", "6012", "Castêlo da Maia - Areosa"],
    ]),
    "trips.txt": csv([
      ["route_id", "service_id", "trip_id", "trip_headsign", "trip_short_name", "direction_id", "shape_id", "pattern_id"],
      ["ln:5001:0", "A-U", "A-U:5001:0:1:0755", "Sete Bicas (Metro)", "5001", "0", "rt:5001:0:1", "rt:5001:0:1"],
      ["ln:5001:0", "A-U", "A-U:5001:0:1:2350", "Sete Bicas (Metro)", "5001", "0", "rt:5001:0:1", "rt:5001:0:1"],
      ["ln:5001:0", "A-S", "A-S:5001:0:1:0900", "Sete Bicas (Metro)", "5001", "0", "rt:5001:0:1", "rt:5001:0:1"],
      ["ln:6012:0", "A-U", "A-U:6012:0:2:0700", "Areosa (via Maia)", "6012", "1", "rt:6012:0:2", "rt:6012:0:2"],
      ["ln:6012:0", "A-U", "A-U:6012:0:1:0730", "Castêlo da Maia", "6012", "0", "rt:6012:0:1", "rt:6012:0:1"],
    ]),
    "stop_times.txt": csv([
      ["trip_id", "arrival_time", "departure_time", "stop_id", "stop_sequence", "shape_dist_traveled"],
      ["A-U:5001:0:1:0755", "07:55:00", "07:55:00", "prg:mat:839", "1", "0.0"],
      ["A-U:5001:0:1:0755", "07:58:00", "07:58:00", "prg:mat:200", "2", "0.2"],
      ["A-U:5001:0:1:0755", "08:30:00", "08:30:00", "prg:mat:229", "3", "9.1"],
      ["A-U:5001:0:1:0755", "08:50:00", "08:50:00", "prg:mat:857", "4", "14.0"],
      ["A-U:5001:0:1:2350", "23:50:00", "23:50:00", "prg:mat:839", "1", "0.0"],
      ["A-U:5001:0:1:2350", "23:55:00", "23:55:00", "prg:mat:200", "2", "0.2"],
      ["A-U:5001:0:1:2350", "24:10:00", "24:10:00", "prg:mat:229", "3", "9.1"],
      ["A-U:5001:0:1:2350", "24:30:00", "24:30:00", "prg:mat:857", "4", "14.0"],
      ["A-S:5001:0:1:0900", "09:00:00", "09:00:00", "prg:mat:839", "1", "0.0"],
      ["A-S:5001:0:1:0900", "09:03:00", "09:03:00", "prg:mat:200", "2", "0.2"],
      ["A-S:5001:0:1:0900", "09:35:00", "09:35:00", "prg:mat:229", "3", "9.1"],
      ["A-S:5001:0:1:0900", "09:55:00", "09:55:00", "prg:mat:857", "4", "14.0"],
      ["A-U:6012:0:2:0700", "07:00:00", "07:00:00", "prg:mai:518", "1", "0.0"],
      ["A-U:6012:0:2:0700", "07:14:00", "07:14:00", "prg:mai:552", "2", "3.5"],
      ["A-U:6012:0:2:0700", "08:00:00", "08:00:00", "prg:mat:857", "3", "12.0"],
      ["A-U:6012:0:1:0730", "07:30:00", "07:30:00", "prg:mat:857", "1", "0.0"],
      ["A-U:6012:0:1:0730", "08:05:00", "08:05:00", "prg:mai:552", "2", "8.5"],
    ]),
  },
  FR6KW: {
    "calendar.txt": csv([
      ["service_id", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday", "start_date", "end_date"],
      ["4200", "1", "1", "1", "1", "1", "0", "0", "20261101", "20261231"],
    ]),
    "routes.txt": csv([
      ["route_id", "route_short_name", "route_long_name"],
      ["ln:7001:0", "7001", "Maia - Valongo"],
    ]),
    "trips.txt": csv([
      ["route_id", "service_id", "trip_id", "trip_headsign", "trip_short_name", "direction_id", "shape_id", "pattern_id"],
      ["ln:7001:0", "4200", "4200:7001:0:2:0800", "Valongo (Centro) (via Maia)", "7001", "1", "rt:7001:0:2", "rt:7001:0:2"],
    ]),
    "stop_times.txt": csv([
      ["trip_id", "arrival_time", "departure_time", "stop_id", "stop_sequence", "shape_dist_traveled"],
      ["4200:7001:0:2:0800", "08:00:00", "08:00:00", "prg:mai:518", "1", "0.0"],
      ["4200:7001:0:2:0800", "08:12:00", "08:12:00", "prg:mai:552", "2", "2.0"],
      ["4200:7001:0:2:0800", "08:40:00", "08:40:00", "prg:mat:857", "3", "15.0"],
    ]),
  },
};

/**
 * A UT3 plan (OP1VZ, PLANR) for the trip planner, weekdays only, on real poles. Served only when a test passes
 * PLANNER_PLANS as the plan list. From Cruz (prg:mat:111) to Castêlo da Maia (prg:mai:518):
 * - 9104 goes direct but slowly: 07:50 -> 10:30.
 * - 9101 to Cruz de Pau (prg:mat:229), change to 9102 to Sete Bicas (prg:mat:857), walk 233 m to Parque do
 *   Carriçal (prg:mat:864), take 9103: 08:00 -> 09:40, and an hour-later copy 08:30 -> 10:10.
 * - A last 9101 at 23:00, whose only onward bus is the next morning's.
 * On Thursday 2026-12-10 only (service B), an evening with backups, from Cruz to Castêlo da Maia:
 * - 9201 direct, quick: 18:43 -> 18:50, and 19:08 -> 19:15. The best options. The 18:43 starts at Usf Dunas
 *   (prg:mat:507, 141 m away) at 18:41: one waits for it at Cruz rather than walking there to leave earlier. It
 *   calls at Vilar do Senhor at 18:46, where a backup could change onto it: no backup, as it is the same late bus.
 * - 9202 leaves earlier but is slower: 18:35 -> 18:58, or change at Vilar do Senhor (prg:mat:200) to 9204: -> 18:52.
 *   Hidden by the 18:43, which leaves later and arrives earlier, but worth taking if that one runs late. It too calls
 *   at Usf Dunas first (18:33), where nobody should be sent to catch it.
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
    ["ln:9101", "W", "W:9101:0800", "Cruz de Pau", "9101", "0", "p9101", "p9101"],
    ["ln:9101", "W", "W:9101:0830", "Cruz de Pau", "9101", "0", "p9101", "p9101"],
    ["ln:9101", "W", "W:9101:2300", "Cruz de Pau", "9101", "0", "p9101", "p9101"],
    ["ln:9102", "W", "W:9102:0845", "Maia", "9102", "0", "p9102", "p9102"],
    ["ln:9102", "W", "W:9102:0915", "Maia", "9102", "0", "p9102", "p9102"],
    ["ln:9103", "W", "W:9103:0910", "Castêlo da Maia", "9103", "0", "p9103", "p9103"],
    ["ln:9103", "W", "W:9103:0940", "Castêlo da Maia", "9103", "0", "p9103", "p9103"],
    ["ln:9104", "W", "W:9104:0750", "Castêlo da Maia", "9104", "0", "p9104", "p9104"],
    ["ln:9201", "B", "B:9201:1843", "Castêlo da Maia", "9201", "0", "p9201", "p9201"],
    ["ln:9201", "B", "B:9201:1908", "Castêlo da Maia", "9201", "0", "p9201", "p9201"],
    ["ln:9202", "B", "B:9202:1835", "Castêlo da Maia", "9202", "0", "p9202", "p9202"],
    ["ln:9203", "B", "B:9203:1831", "Castêlo da Maia", "9203", "0", "p9203", "p9203"],
    ["ln:9204", "B", "B:9204:1844", "Castêlo da Maia", "9204", "0", "p9204", "p9204"],
    ["ln:9205", "B", "B:9205:1833", "Castêlo da Maia", "9205", "0", "p9205", "p9205"],
  ]),
  "stop_times.txt": csv([
    ["trip_id", "arrival_time", "departure_time", "stop_id", "stop_sequence", "shape_dist_traveled"],
    ...stopTimes("W:9101:0800", [["08:00", "prg:mat:111"], ["08:10", "prg:mat:200"], ["08:40", "prg:mat:229"]]),
    ...stopTimes("W:9101:0830", [["08:30", "prg:mat:111"], ["08:40", "prg:mat:200"], ["09:10", "prg:mat:229"]]),
    ...stopTimes("W:9101:2300", [["23:00", "prg:mat:111"], ["23:10", "prg:mat:200"], ["23:40", "prg:mat:229"]]),
    ...stopTimes("W:9102:0845", [["08:45", "prg:mat:229"], ["09:00", "prg:mat:857"], ["09:20", "prg:mai:552"]]),
    ...stopTimes("W:9102:0915", [["09:15", "prg:mat:229"], ["09:30", "prg:mat:857"], ["09:50", "prg:mai:552"]]),
    ...stopTimes("W:9103:0910", [["09:10", "prg:mat:864"], ["09:40", "prg:mai:518"]]),
    ...stopTimes("W:9103:0940", [["09:40", "prg:mat:864"], ["10:10", "prg:mai:518"]]),
    ...stopTimes("W:9104:0750", [["07:50", "prg:mat:111"], ["08:30", "prg:mat:200"], ["10:30", "prg:mai:518"]]),
    ...stopTimes("B:9201:1843", [["18:41", "prg:mat:507"], ["18:43", "prg:mat:111"], ["18:46", "prg:mat:200"], ["18:50", "prg:mai:518"]]),
    ...stopTimes("B:9201:1908", [["19:08", "prg:mat:111"], ["19:15", "prg:mai:518"]]),
    ...stopTimes("B:9202:1835", [["18:33", "prg:mat:507"], ["18:35", "prg:mat:111"], ["18:40", "prg:mat:200"], ["18:58", "prg:mai:518"]]),
    ...stopTimes("B:9203:1831", [["18:31", "prg:mat:111"], ["19:30", "prg:mai:518"]]),
    ...stopTimes("B:9204:1844", [["18:44", "prg:mat:200"], ["18:52", "prg:mai:518"]]),
    ...stopTimes("B:9205:1833", [["18:33", "prg:mat:111"], ["18:59", "prg:mai:518"]]),
  ]),
};

export const PLANS: HubPlan[] = [
  plan("6SZUY", "KJTOU", "UT1", 20261201, 20261231, true),
  plan("FR6KW", "1H6XC", "UT2", 20261111, 20261231, true),
  plan("OLD01", "KJTOU", "UT1", 20260724, 20261130, false), // inactive: never loaded
];

/** Only the planner test plan (UT3), so the other lots have no timetable. */
export const PLANNER_PLANS: HubPlan[] = [plan("PLANR", "OP1VZ", "UT3", 20261201, 20261231, true)];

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
  // 5001 07:55 is 3 min late at Cruz de Pau (hub stop 281263, seq 3).
  eta("[6SZUY][KJTOU]A-U:5001:0:1:0755", "281263", 3, "08:33", "1-205"),
  eta("[6SZUY][KJTOU]A-U:5001:0:1:0755", "556843", 4, "08:53", "1-205"),
  // A UT2 trip whose ETA names UT1's record (106736) of the shared Maia (Igreja) pole: must still match.
  eta("[FR6KW][1H6XC]4200:7001:0:2:0800", "106736", 2, "08:15", "13613"),
  // A trip the timetable doesn't have: reported as unmatched, never merged.
  eta("[6SZUY][KJTOU]A-U:9999:0:1:0800", "281263", 5, "08:20", "1-999"),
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
  pos("[KJTOU]1-205", "KJTOU", "[6SZUY][KJTOU]A-U:5001:0:1:0755", "5001", "prg:mat:200", 20),
  // prg:mai:518 is a known pole, but UT2 has no hub record of it: pole yes, hubStopId null.
  pos("[1H6XC]13613", "1H6XC", "[FR6KW][1H6XC]4200:7001:0:2:0800", "7001", "prg:mai:518", 5),
  // Same fleet number as UT1's 1-205, and a second vehicle on the same 7001 trip.
  pos("[1H6XC]1-205", "1H6XC", "[FR6KW][1H6XC]4200:7001:0:2:0800", "7001", "prg:mai:518", 8, null),
  // A trip the timetable does not have, at a pole the hub does not know.
  pos("[KJTOU]1-999", "KJTOU", "[6SZUY][KJTOU]A-U:9999:0:1:0800", "5001", "prg:xxx:1", 40),
];

const HTML_404 = "<!DOCTYPE html><html><head><title>GO | 404 Not Found</title></head></html>";

const ROUTES: Record<string, string> = {
  "/53JAZ/agencies": "agencies.json",
  "/53JAZ/network/stops": "stops.json",
  "/53JAZ/network/lines": "lines.json",
};

/**
 * A HubClient whose fetch serves recorded fixtures and the synthetic plans; unknown paths get the hub's HTML 404.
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
    const file = ROUTES[path];
    if (!file) return new Response(HTML_404, { status: 404, headers: { "content-type": "text/html" } });
    return new Response(readFileSync(new URL(`./fixtures/${file}`, import.meta.url)), { headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { hub: new HubClient({ fetchImpl }), calls };
}

/**
 * Espinho to Casa da Música, recorded 2026-12-22 (see the fixture's _comment): the UT4 (9511) and UT5 (2031, 2046) plan
 * excerpts, those poles' and lines' hub records next to the base fixtures, and the geocoder's answers by query text.
 */
export function espinhoHub(edit: (files: Record<string, Record<string, string>>) => void = () => {}): ReturnType<typeof fixtureHub> {
  const rec = fixture<{
    plans: HubPlan[];
    planFiles: Record<string, Record<string, string>>;
    stops: unknown[];
    lines: unknown[];
    geocode: Record<string, unknown[]>;
  }>("espinho-casa-da-musica.json");
  const files = structuredClone(rec.planFiles);
  edit(files);
  Object.assign(PLAN_FILES, files);
  return fixtureHub({
    "/53JAZ/plans": rec.plans,
    "/53JAZ/eta": [],
    "/53JAZ/network/stops": [...data<unknown[]>("stops.json"), ...rec.stops],
    "/53JAZ/network/lines": [...data<unknown[]>("lines.json"), ...rec.lines],
    "/motis/geocode": (url: URL) => rec.geocode[url.searchParams.get("text") ?? ""] ?? [],
  });
}
