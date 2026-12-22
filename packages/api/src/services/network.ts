import { type HubClient } from "../hub/client.js";
import type { HubAgency, HubGeocodeResult, HubLine, HubStop } from "../hub/types.js";
import { restoreAccents } from "../lib/accents.js";
import { placeArea } from "../lib/areas.js";
import { Cached } from "../lib/cache.js";
import { badRequest, notFound } from "../lib/errors.js";
import { haversineMeters, parseLatLon } from "../lib/geo.js";
import { cmp, cmpLineNumber, normalize, scoreText } from "../lib/text.js";
import { buildNetworkIndex, type Line, type NetworkIndex, type Stop } from "./network-index.js";

const NETWORK_TTL_MS = 60 * 60 * 1000;
/**
 * Geocoder answers are kept this long, per query text. The hub answers the same text one at a time (8 identical queries
 * at once took 8x as long), so a caller asking about one place in parallel would otherwise queue behind itself.
 */
const GEOCODE_TTL_MS = 10 * 60 * 1000;
const GEOCODE_CACHE_MAX = 200;
/** A name from the geocoder borrows accents from data this close to the hit. */
const ACCENT_RADIUS_M = 300;
/** A geocoded place is "served" when a UNIR stop is this close: the network's own data says it is in the area UNIR covers. */
const SERVED_RADIUS_M = 1000;

export interface StopHit extends Stop {
  distanceM?: number;
}

export interface Place {
  name: string;
  /** The town or parish to name the place by ("Porto"), never a list of merged parishes. */
  area: string | null;
  /** The union of parishes the place is in, when `area` names something else ("Cedofeita, Santo Ildefonso, … e Vitória"). */
  parish?: string;
  latitude: number;
  longitude: number;
  source: "coordinates" | "geocoder";
  /** Geocoded, but no answer had every word of the query (in its name or area): the place may be the wrong one. */
  partialMatch?: true;
}

export interface StopSearch {
  query?: string;
  municipality?: string;
  near?: string;
  radiusM?: number;
  limit?: number;
}

export interface LineSearch {
  query?: string;
  municipality?: string;
  limit?: number;
}

/** Loads and caches the static network (agencies, stops, lines) and answers searches over it. */
export class NetworkService {
  private readonly index: Cached<NetworkIndex>;
  private readonly geocodes = new Map<string, Cached<HubGeocodeResult[]>>();

  constructor(
    private readonly hub: HubClient,
    private readonly now: () => number = Date.now,
  ) {
    this.index = new Cached(() => this.loadIndex(), NETWORK_TTL_MS);
  }

  get(): Promise<NetworkIndex> {
    return this.index.get();
  }

  private async loadIndex(): Promise<NetworkIndex> {
    const [agencies, stops, lines] = await Promise.all([
      this.hub.org<HubAgency[]>("/agencies"),
      this.hub.org<HubStop[]>("/network/stops"),
      this.hub.org<HubLine[]>("/network/lines"),
    ]);
    const index = buildNetworkIndex(agencies, stops, lines);
    for (const w of index.warnings) console.warn(`[network] ${w}`);
    return index;
  }

  async searchStops(p: StopSearch): Promise<{ place?: Place; otherPlaces?: Place[]; stops: StopHit[]; truncated: boolean }> {
    const index = await this.get();
    const query = p.query?.trim() || undefined;
    if (!query && !p.near) throw badRequest("MISSING_QUERY", "Pass a query (stop name or id), near (\"lat,lon\" or a place), or both.");
    const limit = p.limit ?? 10;
    const radiusM = p.radiusM ?? 500;

    let candidates: StopHit[] = index.stops;
    const muni = p.municipality ? matchMunicipality(index, p.municipality) : undefined;
    if (muni) candidates = candidates.filter((s) => s.municipality === muni);

    let place: Place | undefined;
    let otherPlaces: Place[] | undefined;
    if (p.near) {
      const located = await this.locate(p.near, index);
      place = located.place;
      otherPlaces = located.others.length ? located.others : undefined;
      const { latitude, longitude } = place;
      candidates = candidates
        .map((s) => ({ ...s, distanceM: Math.round(haversineMeters(latitude, longitude, s.latitude, s.longitude)) }))
        .filter((s) => s.distanceM <= radiusM);
    }

    let ranked: { s: StopHit; score: number }[];
    if (query) {
      const q = normalize(query);
      ranked = candidates.map((s) => ({ s, score: scoreStop(s, q) })).filter((x) => x.score > 0);
    } else {
      ranked = candidates.map((s) => ({ s, score: 0 }));
    }
    ranked.sort((a, b) => b.score - a.score || (a.s.distanceM ?? 0) - (b.s.distanceM ?? 0) || cmp(a.s.id, b.s.id));
    return { place, otherPlaces, stops: ranked.slice(0, limit).map((x) => x.s), truncated: ranked.length > limit };
  }

  async searchLines(p: LineSearch): Promise<{ lines: Line[]; truncated: boolean }> {
    const index = await this.get();
    const query = p.query?.trim() || undefined;
    const limit = p.limit ?? 20;
    let candidates = index.lines;
    if (p.municipality) {
      const muni = matchMunicipality(index, p.municipality);
      candidates = candidates.filter((l) => l.municipalities.includes(muni));
    }
    if (!query) {
      if (!p.municipality) throw badRequest("MISSING_QUERY", "Pass a query (line number, name or place) and/or a municipality.");
      return { lines: candidates.slice(0, limit), truncated: candidates.length > limit };
    }
    const q = normalize(query);
    const ranked = candidates
      .map((l) => ({ l, score: scoreLine(l, q) }))
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score || cmpLineNumber(a.l.id, b.l.id) || cmp(a.l.hubLineId, b.l.hubLineId));
    return { lines: ranked.slice(0, limit).map((x) => x.l), truncated: ranked.length > limit };
  }

  /** One hub geocoder call per distinct request within the TTL; concurrent callers share it. */
  private geocode(path: string): Promise<HubGeocodeResult[]> {
    let c = this.geocodes.get(path);
    if (!c) {
      if (this.geocodes.size >= GEOCODE_CACHE_MAX) this.geocodes.delete(this.geocodes.keys().next().value!);
      c = new Cached(() => this.hub.get<HubGeocodeResult[]>(path), GEOCODE_TTL_MS, this.now);
      this.geocodes.set(path, c);
    }
    const hit = c;
    // A failed answer is not kept: the next caller asks the hub again.
    return hit.get().catch((err: unknown) => {
      if (this.geocodes.get(path) === hit) this.geocodes.delete(path);
      throw err;
    });
  }

  /** "lat,lon" is used as is; anything else goes to the hub geocoder, restricted to the UNIR area. */
  async locate(near: string, index: NetworkIndex): Promise<{ place: Place; others: Place[] }> {
    const coords = parseLatLon(near);
    if (coords) {
      return { place: { name: near.trim(), area: null, latitude: coords.lat, longitude: coords.lon, source: "coordinates" }, others: [] };
    }
    const box = networkBox(index);
    const qs = new URLSearchParams({ text: near.trim(), numResults: "20", place: `${box.centerLat},${box.centerLon}`, placeBias: "5" });
    const results = await this.geocode(`/motis/geocode?${qs}`);
    const byPlace = new Map<Place, HubGeocodeResult>();
    const inArea = results
      .filter((r) => r.lat >= box.minLat && r.lat <= box.maxLat && r.lon >= box.minLon && r.lon <= box.maxLon)
      .map((r): Place => {
        const p: Place = {
          name: r.name,
          area: r.areas?.find((a) => a.default)?.name ?? null,
          latitude: r.lat,
          longitude: r.lon,
          source: "geocoder",
        };
        byPlace.set(p, r);
        return p;
      });
    const q = normalize(near);
    // The fit to the query decides first: an exact match with no UNIR stop nearby still beats a weaker match elsewhere.
    // Among equal fits, a place with a UNIR stop nearby comes first: a name that exists in several parts of the country
    // ("Espinho") is the one UNIR serves, not the namesake inside the same bounding box. Then a place named by its own
    // area (the town "Espinho" in the area Espinho, not a shop in Gaia); then the geocoder's order.
    const ranked = inArea
      .map((p, i) => ({ p, i, fit: placeFit(p, q), served: hasStopNear(index, p, SERVED_RADIUS_M), named: namedByArea(byPlace.get(p), q) }))
      .sort((a, b) => b.fit - a.fit || Number(b.served) - Number(a.served) || Number(b.named) - Number(a.named) || a.i - b.i);
    // Ranking reads the geocoder's own area (the parish); the answer names the place as people do.
    const shown = (p: Place, hit: HubGeocodeResult | undefined): Place => {
      const name = restoreAccents(p.name, accentSources(p, hit, results, index));
      const { area, parish } = placeArea(hit?.areas);
      return { ...p, name, area, ...(parish ? { parish } : {}) };
    };
    const [first, ...rest] = ranked.map((x) => ({ ...x, p: shown(x.p, byPlace.get(x.p)) }));
    if (!first) throw notFound("PLACE_NOT_FOUND", `No place called "${near}" was found in the UNIR area. Try another name or pass "lat,lon".`);
    const place = first.fit > 0 ? first.p : { ...first.p, partialMatch: true as const };
    return { place, others: rest.slice(0, 4).map((x) => x.p) };
  }
}

/**
 * Texts that may spell a geocoded name's words with their accents: the hit's own areas ("Campanhã" for the stop
 * "Porto Campanha"), the other geocoder answers nearby, and the names and places of UNIR stops nearby.
 */
function accentSources(p: Place, hit: HubGeocodeResult | undefined, results: HubGeocodeResult[], index: NetworkIndex): string[] {
  const near = (lat: number, lon: number) => haversineMeters(p.latitude, p.longitude, lat, lon) <= ACCENT_RADIUS_M;
  const out: string[] = [];
  for (const a of hit?.areas ?? []) out.push(a.name);
  for (const r of results) {
    if (r !== hit && near(r.lat, r.lon)) out.push(r.name);
  }
  for (const s of index.stops) {
    if (near(s.latitude, s.longitude)) out.push(s.name, ...[s.locality, s.parish, s.municipality].filter((x): x is string => !!x));
  }
  return out;
}

/** Exact (accent/case-insensitive) municipality match; 400 listing the known ones otherwise. */
function matchMunicipality(index: NetworkIndex, input: string): string {
  const q = normalize(input);
  const m = index.municipalities.find((x) => normalize(x) === q);
  if (!m) throw badRequest("UNKNOWN_MUNICIPALITY", `"${input}" is not a municipality served by UNIR.`, { municipalities: index.municipalities });
  return m;
}

/** Name first; then the name together with locality/parish/municipality ("igreja lavra"); exact ids win. */
export function scoreStop(s: Stop, q: string): number {
  if (q === normalize(s.id) || s.lots.some((l) => l.hubStopId === q)) return 200;
  const byName = scoreText(s.name, q);
  if (byName) return byName;
  const context = [s.name, s.locality, s.parish, s.municipality].filter(Boolean).join(" ");
  const byContext = scoreText(context, q);
  return byContext >= 60 ? 40 : 0;
}

/** Number first, then the line's name, then the places it serves. */
export function scoreLine(l: Line, q: string): number {
  if (q === l.id) return 200;
  if (/^\d+$/.test(q)) return l.id.startsWith(q) ? 150 : 0;
  const byName = scoreText(l.name, q);
  const byPlace = Math.max(0, ...[...l.localities, ...l.municipalities].map((p) => scoreText(p, q)));
  return Math.max(byName, Math.round(byPlace * 0.7));
}

/**
 * How well a geocoded place accounts for the query, to re-rank the geocoder's fuzzy answers (higher is better):
 * 0 when some query word is in neither the name nor the area; otherwise a place whose area is only partly named
 * scores lower than one whose area is named whole. "Estação de Rio Tinto" -> "Praça da Estação" (area Rio Tinto) beats
 * "Estação de serviço" (area Fonte Boa e Rio Tinto, two words the query never said). Of the names holding every word,
 * those beginning with them (101) rank above the rest (100). Ties keep the geocoder's order.
 */
export function placeFit(p: Place, q: string): number {
  const words = q.split(" ").filter(Boolean);
  if (!words.length) return 0;
  const name = normalize(p.name).split(" ");
  const area = p.area ? normalize(p.area).split(" ") : [];
  const has = (ws: string[], w: string) => ws.some((x) => x.startsWith(w));
  const fromArea = words.filter((w) => !has(name, w));
  if (!fromArea.every((w) => has(area, w))) return 0;
  // Every query word is in the name. One that begins with them ("Universidade de Aveiro") is the place asked for; one with
  // words before them ("Livraria da Universidade de Aveiro") is something inside or near it. Among names that all begin
  // with them, or none does, the geocoder's order decides ("Baguim do Monte", the parish, before "Baguim", a hamlet).
  if (!fromArea.length) return words.every((w, i) => name[i]?.startsWith(w)) ? 101 : 100;
  const unnamed = area.filter((a) => !words.some((w) => a.startsWith(w))).length;
  return 99 - Math.min(unnamed, 98);
}

/** Whether some UNIR stop is within `radiusM` of the place. */
function hasStopNear(index: NetworkIndex, p: Place, radiusM: number): boolean {
  // About 111 km per degree of latitude: a cheap box test before the exact distance.
  const dLat = radiusM / 111_000;
  const dLon = dLat / Math.max(0.1, Math.cos((p.latitude * Math.PI) / 180));
  for (const s of index.stops) {
    if (Math.abs(s.latitude - p.latitude) > dLat || Math.abs(s.longitude - p.longitude) > dLon) continue;
    if (haversineMeters(p.latitude, p.longitude, s.latitude, s.longitude) <= radiusM) return true;
  }
  return false;
}

/** Whether every word of the query is in one of the hit's areas (any level): the hit is the place its area is named after. */
function namedByArea(hit: HubGeocodeResult | undefined, q: string): boolean {
  const words = q.split(" ").filter(Boolean);
  if (!words.length) return false;
  return (hit?.areas ?? []).some((a) => {
    const area = normalize(a.name).split(" ");
    return words.every((w) => area.some((x) => x.startsWith(w)));
  });
}

function networkBox(index: NetworkIndex) {
  let minLat = Infinity, maxLat = -Infinity, minLon = Infinity, maxLon = -Infinity;
  for (const s of index.stops) {
    minLat = Math.min(minLat, s.latitude);
    maxLat = Math.max(maxLat, s.latitude);
    minLon = Math.min(minLon, s.longitude);
    maxLon = Math.max(maxLon, s.longitude);
  }
  const pad = 0.02; // about 2 km
  return {
    minLat: minLat - pad,
    maxLat: maxLat + pad,
    minLon: minLon - pad,
    maxLon: maxLon + pad,
    centerLat: +((minLat + maxLat) / 2).toFixed(4),
    centerLon: +((minLon + maxLon) / 2).toFixed(4),
  };
}
