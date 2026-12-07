import type { HubClient } from "../hub/client.js";
import type { HubAlert } from "../hub/types.js";
import { Cached } from "../lib/cache.js";
import { cmp, cmpLineNumber } from "../lib/text.js";
import { epochToLisbonIso } from "../lib/time.js";
import { type NetworkIndex, resolveLineId, resolveStopId } from "./network-index.js";
import type { NetworkService } from "./network.js";

/** The hub caches alerts for 30 s. An alert list a little old is better than none. */
const ALERTS_TTL_MS = 30_000;

export interface Alert {
  id: string;
  title: string;
  description: string;
  cause: string;
  effect: string;
  /** Lot of the publishing agency, e.g. "UT1". */
  lot: string | null;
  start: string;
  end: string | null;
  activeNow: boolean;
  scope: "lines" | "stops" | "agency";
  /** Line numbers the alert names (for scope stops: the lines affected at those stops). */
  lines: string[];
  /** Stops the alert names, as pole ids, with the lines affected there (empty = all). */
  stops: { stopId: string; name: string; lines: string[] }[];
  /** Hub ids the alert names that are not in the UNIR network (kept, never guessed). */
  unresolved: string[];
  infoUrl: string | null;
  imageUrl: string | null;
}

export interface AlertQuery {
  line?: string;
  stop?: string;
  now: number;
}

export class AlertService {
  private readonly cache: Cached<HubAlert[]>;

  constructor(
    hub: HubClient,
    private readonly network: NetworkService,
  ) {
    this.cache = new Cached(() => hub.org<HubAlert[]>("/alerts"), ALERTS_TTL_MS);
  }

  async list(q: AlertQuery): Promise<{ line?: string; stop?: { stopId: string; name: string }; alerts: Alert[] }> {
    const index = await this.network.get();
    const line = q.line ? resolveLineId(index, q.line) : undefined;
    const stop = q.stop ? resolveStopId(index, q.stop) : undefined;
    const raw = await this.cache.get();
    let alerts = raw
      .filter((a) => a.active_period_end_date === null || a.active_period_end_date >= q.now)
      .map((a) => mapAlert(a, index, q.now));
    if (line) alerts = alerts.filter((a) => affectsLine(a, line.id, line.lot));
    if (stop) {
      const lots = new Set(stop.lots.map((l) => l.lot));
      alerts = alerts.filter((a) => a.stops.some((s) => s.stopId === stop.id) || stop.lines.some((l) => a.lines.includes(l)) || (a.scope === "agency" && lots.has(a.lot)));
    }
    alerts.sort((a, b) => Number(b.activeNow) - Number(a.activeNow) || cmp(a.start, b.start) || cmp(a.id, b.id));
    return { ...(line ? { line: line.id } : {}), ...(stop ? { stop: { stopId: stop.id, name: stop.name } } : {}), alerts };
  }
}

function affectsLine(a: Alert, line: string, lot: string | null): boolean {
  if (a.scope === "agency") return a.lot !== null && a.lot === lot;
  return a.lines.includes(line);
}

/** Hub ids to UNIR ids, by exact lookup only. */
export function mapAlert(a: HubAlert, index: NetworkIndex, now: number): Alert {
  const unresolved = new Set<string>();
  const lineOf = (hubLineId: string): string | null => {
    const l = index.lineByHubId.get(hubLineId);
    if (!l) unresolved.add(hubLineId);
    return l?.id ?? null;
  };
  const lines = new Set<string>();
  const stops = new Map<string, { stopId: string; name: string; lines: Set<string> }>();
  for (const r of a.references ?? []) {
    if (a.reference_type === "lines") {
      const l = lineOf(r.parent_id);
      if (l) lines.add(l);
    } else if (a.reference_type === "stops") {
      const pole = index.hubStopToStop.get(r.parent_id);
      const s = pole ? index.stopById.get(pole) : undefined;
      const children = r.child_ids.map(lineOf).filter((x): x is string => x !== null);
      children.forEach((l) => lines.add(l));
      if (!s) {
        unresolved.add(r.parent_id);
        continue;
      }
      let e = stops.get(s.id);
      if (!e) stops.set(s.id, (e = { stopId: s.id, name: s.name, lines: new Set() }));
      children.forEach((l) => e.lines.add(l));
      // A stop alert naming no line applies to every line at the stop.
      if (r.child_ids.length === 0) s.lines.forEach((l) => lines.add(l));
    }
  }
  const end = a.active_period_end_date;
  return {
    id: a._id,
    title: a.title,
    description: a.description,
    cause: a.cause,
    effect: a.effect,
    lot: index.lotByAgency.get(a.agency_id) ?? null,
    start: epochToLisbonIso(a.active_period_start_date),
    end: end === null ? null : epochToLisbonIso(end),
    activeNow: a.active_period_start_date <= now && (end === null || now <= end),
    scope: a.reference_type,
    lines: [...lines].sort(cmpLineNumber),
    stops: [...stops.values()].sort((x, y) => cmp(x.stopId, y.stopId)).map((x) => ({ ...x, lines: [...x.lines].sort(cmpLineNumber) })),
    unresolved: [...unresolved].sort(cmp),
    infoUrl: a.info_url,
    imageUrl: a.image_url,
  };
}
