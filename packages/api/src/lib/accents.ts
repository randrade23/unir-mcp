/**
 * Restores accents the TML hub's geocoder drops: stops it indexes from GTFS come back as "Porto Campanha" while the
 * same hit's area is "Campanhã". No word list is kept here. The accented spellings come from the data around the hit:
 * its own area names, other geocoder results and UNIR stops in the same spot.
 */

const WORD = /[\p{L}\p{N}]+/gu;
const COMBINING = /[̀-ͯ]/g;

/** Lowercase without accents. */
const fold = (s: string): string => s.normalize("NFD").replace(COMBINING, "").toLowerCase();

/** True when the word has no accents to lose, so a source spelling may add them. */
const isPlain = (w: string): boolean => w.normalize("NFD") === w;

/** Applies the casing of `like` (ALL CAPS, Capitalised or lowercase) to `word`. */
function withCase(word: string, like: string): string {
  const w = word.toLowerCase();
  if (like.length > 1 && like === like.toUpperCase()) return w.toUpperCase();
  if (like[0] !== like[0]!.toLowerCase()) return w[0]!.toUpperCase() + w.slice(1);
  return w;
}

/**
 * Gives each unaccented word of `name` the accented spelling the `sources` use for it ("Campanha" -> "Campanhã"),
 * word by word, keeping the rest of the name as is. A word is left alone when the sources disagree on its spelling.
 */
export function restoreAccents(name: string, sources: Iterable<string>): string {
  const spellings = new Map<string, Set<string>>();
  for (const source of sources) {
    for (const [raw] of source.matchAll(WORD)) {
      if (isPlain(raw)) continue;
      const key = fold(raw);
      const lower = raw.toLowerCase();
      const set = spellings.get(key);
      if (set) set.add(lower);
      else spellings.set(key, new Set([lower]));
    }
  }
  if (spellings.size === 0) return name;
  return name.replace(WORD, (word) => {
    if (!isPlain(word)) return word;
    const found = spellings.get(fold(word));
    return found?.size === 1 ? withCase([...found][0]!, word) : word;
  });
}
