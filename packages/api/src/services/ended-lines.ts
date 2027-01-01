/**
 * Lines that no longer run, and their last day, for when the source still lists them or its last timetable stands in for
 * a missing one (see stand-in.ts). They keep their times up to that day and get none after it. Kept by hand: delete an
 * entry once the source has a timetable without the line.
 */
export const ENDED_LINES: ReadonlyMap<string, string> = new Map([
  // Replaced by line 6309. https://echoboomer.pt/vao-viajar-entre-a-trofa-e-o-porto-a-rede-de-transportes-muda-ja-a-1-de-janeiro
  ["6313", "2026-12-31"],
  ["6316", "2026-12-31"],
]);

export const hasEnded = (line: string, date: string): boolean => {
  const last = ENDED_LINES.get(line);
  return last !== undefined && date > last;
};
