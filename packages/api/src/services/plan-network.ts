import type { HubLine, HubStop } from "../hub/types.js";
import { cmp } from "../lib/text.js";
import type { Timetable } from "./gtfs.js";

/**
 * The municipality a pole code names, seen in the hub's own stop records. Used only for plan files that don't say it.
 * A few poles at a border carry the neighbour's code.
 */
const MUNICIPALITIES: Record<string, string> = {
  avr: "Aveiro",
  esp: "Espinho",
  gon: "Gondomar",
  mai: "Maia",
  mat: "Matosinhos",
  oaz: "Oliveira de Azeméis",
  pfr: "Paços de Ferreira",
  pov: "Póvoa de Varzim",
  prd: "Paredes",
  prt: "Porto",
  sjm: "São João da Madeira",
  smf: "Santa Maria da Feira",
  str: "Santo Tirso",
  trf: "Trofa",
  vcd: "Vila do Conde",
  vlg: "Valongo",
  vnf: "Vila Nova de Famalicão",
  vng: "Vila Nova de Gaia",
};

/**
 * The stops and lines of the plan files, in the shape of the hub's own lists, for when those are empty: the hub empties
 * them on a day no plan covers. There are no hub stop ids in the files, so these are made up; only live times need the
 * real ones, and the hub has none of those on such a day either.
 */
export function networkOfPlans(t: Timetable): { stops: HubStop[]; lines: HubLine[] } {
  const stops = new Map<string, HubStop>();
  const lines = new Map<string, HubLine>();
  const towns = new Map<string, Set<string>>();
  for (const trip of t.trips.values()) {
    const lineId = `[${trip.agencyId}]${trip.line}`;
    let line = lines.get(lineId);
    if (!line) {
      const route = t.routes.get(`${trip.agencyId}|${trip.line}`);
      line = {
        _id: lineId,
        agency_id: trip.agencyId,
        short_name: trip.line,
        long_name: route?.name ?? "",
        color: route?.color,
        text_color: route?.textColor,
        municipality_names: [],
        locality_names: [],
        pattern_ids: [],
        route_ids: [],
      };
      lines.set(lineId, line);
      towns.set(lineId, new Set());
    }
    if (line.pattern_ids.includes(trip.patternId)) continue; // trips of one pattern call at the same stops
    line.pattern_ids.push(trip.patternId);
    for (const { stopId } of trip.stopTimes) {
      const pole = t.poles.get(stopId);
      if (!pole) continue;
      const municipality = pole.municipality ?? MUNICIPALITIES[stopId.split(":")[1] ?? ""];
      if (municipality) towns.get(lineId)!.add(municipality);
      const id = `${trip.agencyId}|${stopId}`;
      let stop = stops.get(id);
      if (!stop) {
        stop = {
          _id: id,
          name: pole.name,
          latitude: pole.latitude,
          longitude: pole.longitude,
          agency_ids: [trip.agencyId],
          flags: [{ agency_id: trip.agencyId, stop_id: stopId }],
          legacy_ids: [stopId],
          line_ids: [],
          route_ids: [],
          pattern_ids: [],
          lifecycle_status: "active",
          locality_name: pole.locality,
          parish_name: pole.parish,
          municipality_name: municipality ?? null,
        };
        stops.set(id, stop);
      }
      if (!stop.line_ids.includes(lineId)) stop.line_ids.push(lineId);
    }
  }
  for (const [id, line] of lines) line.municipality_names = [...towns.get(id)!].sort(cmp);
  return { stops: [...stops.values()], lines: [...lines.values()] };
}
