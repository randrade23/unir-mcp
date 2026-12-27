/** Time helpers. CP works in Portuguese mainland local time (Europe/Lisbon). */

export const TZ = "Europe/Lisbon";

const partsFmt = new Intl.DateTimeFormat("en-US", {
  timeZone: TZ,
  hourCycle: "h23",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});

function parts(ms: number): Record<string, string> {
  return Object.fromEntries(partsFmt.formatToParts(new Date(ms)).map((p) => [p.type, p.value]));
}

/** Offset of Lisbon from UTC at the given instant, in minutes (0 or 60). */
function offsetMinutes(ms: number): number {
  const p = parts(ms);
  const asUtc = Date.UTC(+p.year!, +p.month! - 1, +p.day!, +p.hour!, +p.minute!, +p.second!);
  return Math.round((asUtc - ms) / 60_000);
}

/** Current Lisbon wall-clock date (YYYY-MM-DD) and time (HH:mm). */
export function lisbonNow(now: number = Date.now()): { date: string; time: string } {
  const p = parts(now);
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}

/** Converts a Lisbon wall-clock date + "HH:mm" to epoch ms. */
export function lisbonToEpoch(date: string, time: string): number {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  const [hh, mm] = time.split(":").map(Number) as [number, number];
  const guess = Date.UTC(y, m - 1, d, hh, mm);
  const off = offsetMinutes(guess);
  let t = guess - off * 60_000;
  const off2 = offsetMinutes(t);
  if (off2 !== off) t = guess - off2 * 60_000;
  return t;
}

export function epochToLisbonIso(ms: number): string {
  const p = parts(ms);
  const off = offsetMinutes(ms);
  const sign = off >= 0 ? "+" : "-";
  const oh = String(Math.floor(Math.abs(off) / 60)).padStart(2, "0");
  const om = String(Math.abs(off) % 60).padStart(2, "0");
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}${sign}${oh}:${om}`;
}

export function addDays(date: string, days: number): string {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

export function isTime(s: string): boolean {
  return TIME_RE.test(s);
}

/** A Lisbon wall-clock "YYYY-MM-DDTHH:mm" that exists in the calendar. */
export function isLisbonDateTime(s: string): boolean {
  const date = s.slice(0, 10);
  return s[10] === "T" && isTime(s.slice(11)) && DATE_RE.test(date) && !!new Date(`${date}T00:00:00Z`).toJSON()?.startsWith(date);
}

/** Accepts "today", "tomorrow", "YYYY-MM-DD" (Lisbon dates). Defaults to today. */
export function resolveDate(input: string | undefined, now: number = Date.now()): string {
  const today = lisbonNow(now).date;
  if (!input || input === "today" || input === "hoje") return today;
  if (input === "tomorrow" || input === "amanha" || input === "amanhã") return addDays(today, 1);
  if (DATE_RE.test(input)) {
    const ms = Date.parse(`${input}T00:00:00Z`);
    if (!Number.isNaN(ms) && new Date(ms).toISOString().slice(0, 10) === input) return input;
  }
  throw new RangeError(`Invalid date "${input}". Use YYYY-MM-DD, "today" or "tomorrow".`);
}

export function minutesOfDay(hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number) as [number, number];
  return h * 60 + m;
}

/** Parses CP durations like "03h04" into minutes. */
export function durationMinutes(s: string | null | undefined): number | null {
  if (!s) return null;
  const m = /^(\d+)h(\d+)$/.exec(s.trim());
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

/**
 * A GTFS-style service time ("HH:MM:SS", hours may exceed 23) on a service date -> epoch ms.
 * "25:10:00" on 2026-12-07 is 01:10 on 2026-12-08.
 */
export function serviceTimeToEpoch(serviceDate: string, time: string): number {
  const [h, m, s] = time.split(":").map(Number) as [number, number, number?];
  const day = addDays(serviceDate, Math.floor(h / 24));
  const hh = String(h % 24).padStart(2, "0");
  const mm = String(m).padStart(2, "0");
  return lisbonToEpoch(day, `${hh}:${mm}`) + (s ?? 0) * 1000;
}

/** Epoch ms -> Lisbon wall-clock "HH:mm". */
export function epochToLisbonTime(ms: number): string {
  return lisbonNow(ms).time;
}
