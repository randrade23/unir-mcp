import { isHoliday } from "../lib/holidays.js";
import { addDays } from "../lib/time.js";

/** How long after its end a timetable may stand in for a missing one: older than that, no times are better. */
export const STAND_IN_DAYS = 31;
/** How far back from a timetable's end a like day is looked for. */
const LOOK_BACK_DAYS = 56;

const weekday = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay();
/** The evenings before Christmas and New Year run a timetable of their own. */
const isEve = (date: string) => date.endsWith("-12-24") || date.endsWith("-12-31");
/** The school Christmas break (16 December to 3 January in 2026/27), when some lots run fewer buses. */
const inChristmasBreak = (date: string) => date.slice(5) >= "12-16" || date.slice(5) <= "01-03";

/**
 * The day of an ended timetable that says best what would run on a later `date`: the same weekday, or a Sunday for a
 * holiday, in the Christmas break if `date` is and outside it if not (any other like day when there is none). Of those
 * in the timetable's last weeks, the latest one with the services most of them have. Null if there is no such day.
 */
export function standInDay(date: string, from: string, until: string, servicesOn: (d: string) => ReadonlySet<string>): string | null {
  const wanted = isHoliday(date) ? 0 : weekday(date);
  const like: string[] = [];
  for (let i = 0, d = until; i < LOOK_BACK_DAYS && d >= from; i++, d = addDays(d, -1)) {
    if (weekday(d) !== wanted || isEve(d) || (wanted !== 0 && isHoliday(d)) || !servicesOn(d).size) continue;
    like.push(d);
  }
  const sameSeason = like.filter((d) => inChristmasBreak(d) === inChristmasBreak(date));
  const kinds = new Map<string, { latest: string; days: number }>();
  for (const d of sameSeason.length ? sameSeason : like) {
    const kind = [...servicesOn(d)].sort().join("\n");
    const seen = kinds.get(kind);
    if (seen) seen.days++;
    else kinds.set(kind, { latest: d, days: 1 });
  }
  let best: { latest: string; days: number } | null = null;
  for (const k of kinds.values()) if (!best || k.days > best.days) best = k;
  return best?.latest ?? null;
}
