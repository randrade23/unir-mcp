/**
 * A made-up bus network in the shape of the TML hub's answers. No record here comes from the hub: the towns, poles, lines,
 * ids, coordinates (out at sea) and times are invented. The tests rely on these properties:
 * - "Alvora (Igreja)" is one pole with a hub record in each of two lots, whose lines sort by number, not as text.
 * - Four poles are called just "Igreja", in two pairs far apart: an ambiguous name.
 * - "Cruzeiro" is a whole name and also the start of another, "Cruzeiro Do Mar".
 * - "Escola Nova" is 141 m from "Cruzeiro", and "Parque Do Moinho" 233 m from "Cinco Fontes". Every other pole the planner
 *   uses is beyond walking distance of the next.
 * - "Vale Novo (Estação)" has three more poles beside it called only "Estação", found through their parish.
 */
import type { HubAgency, HubLine, HubPlan, HubStop } from "../src/hub/types.js";

export const LOT1 = "KONE1";
export const LOT2 = "2TWO2";
export const LOT3 = "OTRE3";
export const LOT4 = "VFOR4";
export const LOT5 = "8FIV5";
const LOT6 = "0SIX6";

const agency = (_id: string, code: string): HubAgency => ({
  _id,
  code,
  name: "Example buses",
  timezone: "Europe/Lisbon",
  website_url: "https://example.org",
  services: { eta_enabled: true, positions_enabled: true, service_alerts_enabled: false },
});

export const AGENCIES: HubAgency[] = [
  agency(LOT1, "UT1"),
  agency(LOT2, "UT2"),
  agency(LOT4, "UT4"),
  agency(LOT3, "UT3"),
  agency(LOT5, "UT5"),
  agency(LOT6, "UT6"),
];

/** municipality, parish, locality */
type Area = [string, string, string];
const ALVORA: Area = ["Alvora", "Alvora", "Centro"];
const FOLGAR: Area = ["Alvora", "Folgar", "Eirinha"];
const MARINHAL: Area = ["Marinhal", "Marinhal", "Praia Funda"];
const SERRADO: Area = ["Serrado", "Serrado", "Outeirinho"];
const VALE_NOVO: Area = ["Gandra Alta", "Vale Novo", "Lameirinha"];
const BARCOS: Area = ["Foz Velha", "Barcos", "Dunas"];
const PRAIA_CLARA: Area = ["Praia Clara", "Praia Clara", "Bairro Velho"];
const CIDADE: Area = ["Cidade Nova", "Cidade Nova", "Teatro"];

function stop(hubId: string, lot: string, pole: string, name: string, [lat, lon]: [number, number], [municipality, parish, locality]: Area, lines: string[]): HubStop {
  return {
    _id: hubId,
    name,
    short_name: name,
    tts_name: name,
    latitude: lat,
    longitude: lon,
    agency_ids: [lot],
    flags: [{ agency_id: lot, stop_id: pole }],
    legacy_ids: [pole],
    line_ids: lines.map((l) => `[${lot}]${l}`),
    route_ids: lines.map((l) => `[${lot}]ln:${l}:0`),
    pattern_ids: lines.map((l) => `[${lot}]rt:${l}:0:1`),
    lifecycle_status: "active",
    municipality_name: municipality,
    parish_name: parish,
    locality_name: locality,
    district_name: "Example",
  };
}

export const STOPS: HubStop[] = [
  stop("100001", LOT1, "prg:alv:1", "Alvora (Igreja)", [41.47, -9.42], ALVORA, ["1003", "1012", "1020", "1101", "1110"]),
  stop("100002", LOT1, "prg:alv:2", "Castêlo De Alvora (Metro)", [41.51, -9.415], ALVORA, ["1012", "1110"]),
  stop("100003", LOT1, "prg:alv:3", "Alvora (Mercado)", [41.4715, -9.42], ALVORA, ["1003", "1020"]),
  stop("100010", LOT1, "prg:mar:10", "Cruzeiro", [41.5, -9.5], MARINHAL, ["1001", "1004"]),
  stop("100011", LOT1, "prg:mar:11", "Escola Nova", [41.49873, -9.5], MARINHAL, ["1001", "1004"]),
  stop("100020", LOT1, "prg:mar:20", "Vale Da Fonte", [41.485, -9.49], MARINHAL, ["1001"]),
  stop("100030", LOT1, "prg:mar:30", "Cruzeiro Do Mar", [41.43, -9.47], MARINHAL, ["1001", "1101"]),
  stop("100040", LOT1, "prg:mar:40", "Cinco Fontes", [41.432, -9.45], MARINHAL, ["1001", "1004", "1012"]),
  stop("100041", LOT1, "prg:mar:41", "Parque Do Moinho", [41.434095, -9.45], MARINHAL, ["1001", "1004"]),
  stop("100050", LOT1, "prg:mar:50", "Pescadores", [41.4935, -9.48], MARINHAL, ["1001"]),
  stop("100060", LOT1, "prg:mar:60", "Eira Velha", [41.47, -9.48], MARINHAL, ["1001"]),
  stop("100061", LOT1, "prg:mar:61", "Hospital Da Serra", [41.445, -9.465], MARINHAL, ["1001", "1005"]),
  stop("100070", LOT1, "prg:alv:70", "Igreja", [41.52, -9.35], FOLGAR, ["1020"]),
  stop("100071", LOT1, "prg:alv:71", "Igreja", [41.5202, -9.35], FOLGAR, ["1020"]),
  stop("200001", LOT2, "prg:alv:1", "Alvora (Igreja)", [41.47, -9.42], ALVORA, ["2001"]),
  stop("400070", LOT4, "prg:ser:70", "Igreja", [41.25, -9.3], SERRADO, ["4010"]),
  stop("400071", LOT4, "prg:ser:71", "Igreja", [41.25, -9.3005], SERRADO, ["4010"]),
  stop("300002", LOT3, "prg:alv:2", "Castêlo De Alvora (Metro)", [41.51, -9.415], ALVORA, ["3006"]),
];

/** A train station's poles, and two in another town whose parish has no such words. */
export const STATION_STOPS: HubStop[] = [
  stop("210001", LOT2, "prg:gan:1", "Estação", [41.35, -9.35], VALE_NOVO, ["2040"]),
  stop("210002", LOT2, "prg:gan:2", "Estação", [41.3504, -9.3492], VALE_NOVO, ["2020", "2022"]),
  stop("210003", LOT2, "prg:gan:3", "Estação", [41.3504, -9.349], VALE_NOVO, ["2020", "2022"]),
  stop("210004", LOT2, "prg:gan:4", "Vale Novo (Estação)", [41.3501, -9.3506], VALE_NOVO, ["2040"]),
  stop("310001", LOT3, "prg:foz:1", "Barcos - Capitania", [41.65, -9.55], BARCOS, ["3006"]),
  stop("310002", LOT3, "prg:foz:2", "Barcos - Capitania", [41.6502, -9.5501], BARCOS, ["3006"]),
];

const COLORS: Record<string, string> = { [LOT1]: "#112233", [LOT2]: "#445566", [LOT3]: "#778899", [LOT4]: "#AABBCC", [LOT5]: "#DDEEFF" };

function line(lot: string, number: string, name: string, municipalities: string[], localities: string[]): HubLine {
  return {
    _id: `[${lot}]${number}`,
    agency_id: lot,
    short_name: number,
    long_name: name,
    color: COLORS[lot]!,
    text_color: "#FFFFFF",
    facilities: [],
    municipality_names: municipalities,
    locality_names: localities,
    pattern_ids: [`[${lot}]rt:${number}:0:2`, `[${lot}]rt:${number}:0:1`],
    route_ids: [`[${lot}]ln:${number}:0`],
  };
}

export const LINES: HubLine[] = [
  line(LOT1, "1001", "Pescadores - Cinco Fontes (Metro) (via Praia Funda)", ["Marinhal"], ["Praia Funda", "Eira Velha"]),
  line(LOT1, "1003", "Circular | Alvora (Mercado)", ["Alvora"], ["Centro"]),
  line(LOT1, "1004", "Escola Nova - Cinco Fontes (Metro)", ["Marinhal"], ["Moinho"]),
  line(LOT1, "1005", "Hospital da Serra - Alvora (Mercado)", ["Marinhal", "Alvora"], ["Serra"]),
  line(LOT1, "1012", "Castêlo de Alvora - Cinco Fontes (via Alvora)", ["Alvora", "Marinhal"], ["Centro"]),
  line(LOT1, "1020", "Folgar - Alvora (Mercado)", ["Alvora"], ["Eirinha", "Centro"]),
  line(LOT1, "1101", "Noturna | Cruzeiro do Mar - Alvora", ["Marinhal", "Alvora"], ["Centro"]),
  line(LOT1, "1110", "Castêlo de Alvora - Alvora (Igreja)", ["Alvora"], ["Centro"]),
  line(LOT2, "2001", "Alvora - Vale Novo (via Serra)", ["Alvora", "Gandra Alta"], ["Centro"]),
  line(LOT4, "4010", "Serrado - Praia Clara", ["Serrado", "Praia Clara"], ["Outeirinho"]),
  line(LOT3, "3006", "Foz Velha - Castêlo de Alvora", ["Foz Velha", "Alvora"], ["Dunas"]),
];

const csv = (rows: string[][]) => rows.map((r) => r.join(",")).join("\n") + "\n";
const CALENDAR = ["service_id", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday", "start_date", "end_date"];
const EXCEPTION = ["service_id", "date", "exception_type"];
const ROUTE = ["route_id", "route_short_name", "route_long_name"];
const TRIP = ["route_id", "service_id", "trip_id", "trip_headsign", "trip_short_name", "direction_id", "shape_id", "pattern_id"];
const CALL = ["trip_id", "arrival_time", "departure_time", "stop_id", "stop_sequence"];
const calls = (trip: string, at: [string, string][]) => at.map(([hhmm, pole], i) => [trip, `${hhmm}:00`, `${hhmm}:00`, pole, String(i + 1)]);
const removed = (service: string, days: number[]) => days.map((d) => [service, String(20261200 + d), "2"]);

/** Where the journey from Praia Clara to Cidade Nova starts and ends: near poles, not at them. */
export const PRAIA_CLARA_FROM = "41.3,-9.6";
export const CIDADE_NOVA_TO = "41.4,-9.7";

/**
 * Praia Clara to Cidade Nova, by a direct bus of one lot or a detour through Serrado with another. In the school holidays:
 * - UT4's direct 4011 does not run: its plan removes its only weekday service from 21 to 31 December.
 * - UT5 switches to its holiday service, the only one with the 5046. Its 5031 runs on both services' days.
 */
export const DETOUR: { plans: HubPlan[]; planFiles: Record<"PLAN4" | "PLAN5", Record<string, string>>; stops: HubStop[]; lines: HubLine[] } = {
  plans: [
    ["PLAN4", LOT4, "UT4"] as const,
    ["PLAN5", LOT5, "UT5"] as const,
  ].map(([id, lot, code]) => ({
    _id: id,
    agency_id: lot,
    agency_code: code,
    active_from: 20261111,
    active_until: 20261231,
    is_active: true,
    hash: id,
    operation_gtfs_normalized_url: `https://storage.test/plans/${id}.zip?sig=x`,
  })),
  planFiles: {
    PLAN4: {
      "calendar.txt": csv([CALENDAR, ["ut4:WK", "1", "1", "1", "1", "1", "0", "0", "20260901", "20270831"]]),
      "calendar_dates.txt": csv([EXCEPTION, ...removed("ut4:WK", [1, 8, 21, 22, 23, 24, 25, 28, 29, 30, 31])]),
      "routes.txt": csv([ROUTE, ["ln:4011:0", "4011", "Praia Clara (Estação) - Cidade Nova (Metro)"]]),
      "trips.txt": csv([
        TRIP,
        ["ln:4011:0", "ut4:WK", "WK:4011:0:1:0732", "Cidade Nova (Metro)", "4011", "0", "rt:4011:0:1", "rt:4011:0:1"],
        ["ln:4011:0", "ut4:WK", "WK:4011:0:1:0902", "Cidade Nova (Metro)", "4011", "0", "rt:4011:0:1", "rt:4011:0:1"],
      ]),
      "stop_times.txt": csv([
        CALL,
        ...calls("WK:4011:0:1:0732", [["07:32", "prg:prc:1"], ["07:36", "prg:prc:2"], ["08:12", "prg:cid:3"], ["08:17", "prg:cid:1"], ["08:20", "prg:cid:2"]]),
        ...calls("WK:4011:0:1:0902", [["09:02", "prg:prc:1"], ["09:06", "prg:prc:2"], ["09:42", "prg:cid:3"], ["09:47", "prg:cid:1"], ["09:50", "prg:cid:2"]]),
      ]),
    },
    PLAN5: {
      "calendar.txt": csv([
        CALENDAR,
        ["ut5:HOL", "1", "1", "1", "1", "1", "0", "0", "20260101", "20271231"],
        ["ut5:ALL", "1", "1", "1", "1", "1", "0", "0", "20260101", "20271231"],
      ]),
      "calendar_dates.txt": csv([EXCEPTION, ...removed("ut5:ALL", [1, 8, 25]), ...removed("ut5:HOL", [1, 2, 3, 4, 7, 8, 9, 10, 11, 14, 15, 16, 17, 18, 25])]),
      "routes.txt": csv([ROUTE, ["ln:5031:0", "5031", "Serrado - Praia Clara"], ["ln:5046:0", "5046", "Serrado - Cidade Nova"]]),
      "trips.txt": csv([
        TRIP,
        ["ln:5031:0", "ut5:ALL", "ALL:5031:0:2:0810", "Serrado (Zona Comercial)", "5031", "1", "rt:5031:0:2", "rt:5031:0:2"],
        ["ln:5046:0", "ut5:HOL", "HOL:5046:0:1:0915", "Cidade Nova (Metro)", "5046", "0", "rt:5046:0:1", "rt:5046:0:1"],
      ]),
      "stop_times.txt": csv([
        CALL,
        ...calls("ALL:5031:0:2:0810", [["08:10", "prg:prc:3"], ["08:11", "prg:prc:2"], ["08:30", "prg:ser:3"], ["08:47", "prg:ser:1"]]),
        ...calls("HOL:5046:0:1:0915", [["09:15", "prg:ser:2"], ["09:39", "prg:cid:3"], ["09:44", "prg:cid:1"], ["09:47", "prg:cid:2"]]),
      ]),
    },
  },
  stops: [
    stop("410001", LOT4, "prg:prc:1", "Praia Clara (Estação)", [41.29946, -9.6], PRAIA_CLARA, ["4011"]),
    stop("410002", LOT4, "prg:prc:2", "Praia Clara (Tribunal)", [41.304905, -9.6], PRAIA_CLARA, ["4011"]),
    stop("510002", LOT5, "prg:prc:2", "Praia Clara (Tribunal)", [41.304905, -9.6], PRAIA_CLARA, ["5031"]),
    stop("510003", LOT5, "prg:prc:3", "Praia Clara (Biblioteca)", [41.308, -9.6], PRAIA_CLARA, ["5031"]),
    stop("520003", LOT5, "prg:ser:3", "Serrado (Bombeiros)", [41.25, -9.58], SERRADO, ["5031"]),
    stop("520001", LOT5, "prg:ser:1", "Zona Comercial", [41.2, -9.55], SERRADO, ["5031"]),
    stop("520002", LOT5, "prg:ser:2", "Zona Comercial", [41.200235, -9.55], SERRADO, ["5046"]),
    stop("430003", LOT4, "prg:cid:3", "Cidade Nova (Jardim)", [41.39, -9.7], CIDADE, ["4011"]),
    stop("530003", LOT5, "prg:cid:3", "Cidade Nova (Jardim)", [41.39, -9.7], CIDADE, ["5046"]),
    stop("430001", LOT4, "prg:cid:1", "Cidade Nova (Teatro)", [41.402055, -9.7], CIDADE, ["4011"]),
    stop("530001", LOT5, "prg:cid:1", "Cidade Nova (Teatro)", [41.402055, -9.7], CIDADE, ["5046"]),
    stop("430002", LOT4, "prg:cid:2", "Cidade Nova (Metro)", [41.406, -9.7], CIDADE, ["4011"]),
    stop("530002", LOT5, "prg:cid:2", "Cidade Nova (Metro)", [41.406, -9.7], CIDADE, ["5046"]),
  ],
  lines: [
    line(LOT4, "4011", "Praia Clara (Estação) - Cidade Nova (Metro)", ["Praia Clara", "Cidade Nova"], ["Bairro Velho", "Teatro"]),
    line(LOT5, "5031", "Serrado - Praia Clara", ["Serrado", "Praia Clara"], ["Outeirinho", "Bairro Velho"]),
    line(LOT5, "5046", "Serrado - Cidade Nova", ["Serrado", "Cidade Nova"], ["Outeirinho", "Teatro"]),
  ],
};
