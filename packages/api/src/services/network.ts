import { type HubClient } from "../hub/client.js";
import type { HubAgency, HubLine, HubStop } from "../hub/types.js";
import { Cached } from "../lib/cache.js";
import { lisbonNow } from "../lib/time.js";
import { badRequest, notFound } from "../lib/errors.js";
import { haversineMeters } from "../lib/geo.js";
import { cmp, cmpLineNumber, normalize, scoreText } from "../lib/text.js";
import { buildNetworkIndex, type Line, type NetworkIndex, type Stop } from "./network-index.js";
import { middle, resolvePlace } from "./places.js";
import { hasEnded } from "./ended-lines.js";
import type { Timetable } from "./gtfs.js";
import { networkOfPlans } from "./plan-network.js";

const NETWORK_TTL_MS = 60 * 60 * 1000;
export interface StopHit extends Stop {
  distanceM?: number;
}

/** Where `near` is: the point given, or the stop (or the poles of one name) it names. */
export interface Place {
  name: string;
  latitude: number;
  longitude: number;
  source: "coordinates" | "stop";
  /** Every pole of that name there; the position is their middle. */
  stopIds?: string[];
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

  private readonly agencies: Cached<HubAgency[]>;
  /** The last index built from the hub's own lists. */
  private last?: NetworkIndex;

  /** `timetable`: where stops and lines come from when the hub's lists are empty and none was seen before. */
  constructor(
    private readonly hub: HubClient,
    private readonly timetable?: () => Promise<Timetable>,
    private readonly now: () => number = Date.now,
  ) {
    this.agencies = new Cached(() => this.hub.org<HubAgency[]>("/agencies"), NETWORK_TTL_MS, now);
    this.index = new Cached(() => this.loadIndex(), NETWORK_TTL_MS, now);
  }

  /** agency id -> lot code. Apart from the index, which may itself need the timetable. */
  async lotByAgency(): Promise<Map<string, string>> {
    return new Map((await this.agencies.get()).map((a) => [a._id, a.code]));
  }

  get(): Promise<NetworkIndex> {
    return this.index.get();
  }

  private async loadIndex(): Promise<NetworkIndex> {
    let [agencies, stops, lines] = await Promise.all([
      this.agencies.get(),
      this.hub.org<HubStop[]>("/network/stops"),
      this.hub.org<HubLine[]>("/network/lines"),
    ]);
    // The hub answers 200 with empty lists on a day no plan covers. That is not a network: keep the last one.
    const empty = !stops.length || !lines.length;
    if (empty) {
      console.warn("[network] the hub's stop or line list is empty");
      if (this.last) return (this.last = withoutEnded(this.last, lisbonNow(this.now()).date));
      if (this.timetable) ({ stops, lines } = networkOfPlans(await this.timetable()));
    }
    const today = lisbonNow(this.now()).date;
    const built = buildNetworkIndex(agencies, stops, lines);
    for (const w of built.warnings) console.warn(`[network] ${w}`);
    const index = withoutEnded(built, today);
    if (!empty) this.last = index;
    return index;
  }

  async searchStops(p: StopSearch): Promise<{ place?: Place; stops: StopHit[]; truncated: boolean }> {
    const index = await this.get();
    const query = p.query?.trim() || undefined;
    if (!query && !p.near) throw badRequest("MISSING_QUERY", "Pass a query (stop name or id), near (a stop name, stop id or \"lat,lon\"), or both.");
    const limit = p.limit ?? 10;
    const radiusM = p.radiusM ?? 500;

    let candidates: StopHit[] = index.stops;
    const muni = p.municipality ? matchMunicipality(index, p.municipality) : undefined;
    if (muni) candidates = candidates.filter((s) => s.municipality === muni);

    let place: Place | undefined;
    if (p.near) {
      place = nearPlace(p.near.trim(), index);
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
    // The stops a place names come first, before any other that happens to be nearer its middle.
    const named = new Set(place?.stopIds);
    ranked.sort(
      (a, b) => Number(named.has(b.s.id)) - Number(named.has(a.s.id)) || b.score - a.score || (a.s.distanceM ?? 0) - (b.s.distanceM ?? 0) || cmp(a.s.id, b.s.id),
    );
    return { place, stops: ranked.slice(0, limit).map((x) => x.s), truncated: ranked.length > limit };
  }

  /**
   * Every line's colours, under the number departures and trips give it. A number that lots share gets a colour only if
   * they agree on it.
   */
  async lineColors(): Promise<{ lines: { line: string; color: string | null; textColor: string | null }[] }> {
    const hex = (s: string | null) => {
      const m = /^#?([0-9a-f]{6})$/i.exec(s ?? "");
      return m ? `#${m[1]!.toUpperCase()}` : null;
    };
    const byNumber = new Map<string, { line: string; color: string | null; textColor: string | null }>();
    for (const l of (await this.get()).lines) {
      const row = { line: l.id, color: hex(l.color), textColor: hex(l.textColor) };
      const first = byNumber.get(l.id);
      if (!first) byNumber.set(l.id, row);
      else if (first.color !== row.color || first.textColor !== row.textColor) byNumber.set(l.id, { line: l.id, color: null, textColor: null });
    }
    return { lines: [...byNumber.values()] };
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
}

/** The index without the lines that no longer run on `today`; the same one when there are none. */
function withoutEnded(index: NetworkIndex, today: string): NetworkIndex {
  const ended = (l: Line) => hasEnded(l.id, today);
  if (!index.lines.some(ended)) return index;
  const stops = index.stops.map((s) => (s.lines.some((l) => hasEnded(l, today)) ? { ...s, lines: s.lines.filter((l) => !hasEnded(l, today)) } : s));
  const keep = (m: Map<string, Line>) => new Map([...m].filter(([, l]) => !ended(l)));
  return {
    ...index,
    stops,
    stopById: new Map(stops.map((s) => [s.id, s])),
    lines: index.lines.filter((l) => !ended(l)),
    lineByNumber: keep(index.lineByNumber),
    lineByHubId: keep(index.lineByHubId),
  };
}

function nearPlace(text: string, index: NetworkIndex): Place {
  const found = resolvePlace(text, index);
  if ("point" in found) return { name: text, ...found.point, source: "coordinates" };
  const poles = found.stops;
  return { name: poles[0]!.name, ...middle(poles), source: "stop", stopIds: poles.map((s) => s.id) };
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
