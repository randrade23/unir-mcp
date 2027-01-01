/** Portuguese national holidays, when public transport runs its Sunday timetable. */
const FIXED = new Set(["01-01", "04-25", "05-01", "06-10", "08-15", "10-05", "11-01", "12-01", "12-08", "12-25"]);

/** Easter Sunday as days after 1 March (Meeus/Jones/Butcher). */
function easter(year: number): number {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const h = (19 * a + b - Math.floor(b / 4) - Math.floor((b - Math.floor((b + 8) / 25) + 1) / 3) + 15) % 30;
  const l = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - h - (c % 4)) % 7;
  return h + l - 7 * Math.floor((a + 11 * h + 22 * l) / 451) + 21;
}

/** Whether a "YYYY-MM-DD" date is a national holiday: the fixed ones, Good Friday, Easter and Corpus Christi. */
export function isHoliday(date: string): boolean {
  if (FIXED.has(date.slice(5))) return true;
  const year = Number(date.slice(0, 4));
  const days = (Date.parse(`${date}T00:00:00Z`) - Date.UTC(year, 2, 1)) / 86_400_000 - easter(year);
  return days === -2 || days === 0 || days === 60;
}
