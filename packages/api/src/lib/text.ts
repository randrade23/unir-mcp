/**
 * Portuguese connecting words that names use inconsistently ("Estação de Rio Tinto" / "Rio Tinto (Estação)").
 * Articles (a, o, as, os) are kept: alone they are also letters in names like "Bloco A".
 */
const STOP_WORDS = new Set(["de", "da", "do", "das", "dos", "e"]);

/** Lowercase, accent-free, punctuation collapsed to single spaces, stop words dropped. */
export function normalize(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .split(" ")
    .filter((w) => w && !STOP_WORDS.has(w))
    .join(" ");
}

/**
 * Scores how well `text` matches an already-normalized query (0 = no match).
 * exact 100 > whole-word prefix 85 > prefix 80 > every query word prefixes a word 60 > substring 50.
 */
export function scoreText(text: string, q: string): number {
  if (!q) return 0;
  const n = normalize(text);
  if (n === q) return 100;
  if (n.startsWith(q + " ")) return 85;
  if (n.startsWith(q)) return 80;
  const words = n.split(" ");
  if (q.split(" ").every((qw) => words.some((w) => w.startsWith(qw)))) return 60;
  if (n.includes(q)) return 50;
  return 0;
}

/** Deterministic string order that does not depend on the host locale. */
export function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Orders line numbers numerically when both are numeric ("205" < "5001"), else by string. */
export function cmpLineNumber(a: string, b: string): number {
  const na = Number(a);
  const nb = Number(b);
  if (Number.isInteger(na) && Number.isInteger(nb) && na !== nb) return na - nb;
  return cmp(a, b);
}
