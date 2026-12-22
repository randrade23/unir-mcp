/** One administrative area of a geocoder hit, as the hub's MOTIS geocoder returns it (8 = parish, 7 = municipality). */
export interface GeoArea {
  name: string;
  adminLevel: number;
  default?: boolean;
}

const UNION_PREFIX = /^uni[aã]o\s+(?:das|de)\s+freguesias\s+(?:de|da|do|das|dos)\s+/i;

/**
 * Whether a parish name is a union of parishes (Portugal merged many in 2013), and the name its members share if any.
 * "Cedofeita, Santo Ildefonso, Sé, Miragaia, São Nicolau e Vitória" and "Lordelo do Ouro e Massarelos" list several places:
 * no shared name. "Bougado (São Martinho e Santiago)" lists two parishes of one place: "Bougado". "União das freguesias de"
 * in front is dropped first. A name with no list ("Cidade da Maia", "Baguim do Monte (Rio Tinto)") is no union.
 */
export function parishUnion(name: string): { shared: string | null } | null {
  const bare = name.replace(UNION_PREFIX, "").trim();
  const outside = bare.replace(/\([^)]*\)/g, " ");
  const lists = (s: string) => s.includes(",") || /\se\s/.test(s);
  if (lists(outside)) return { shared: null };
  const inside = bare.match(/\(([^)]*)\)/g)?.join(" ") ?? "";
  if (lists(inside)) return { shared: outside.replace(/\s+/g, " ").trim() || null };
  return bare === name.trim() ? null : { shared: bare };
}

/**
 * The area to name a geocoded place by. The geocoder's default area is usually the parish; when that is a union of parishes
 * nobody says it ("Casa da Música, Cedofeita, Santo Ildefonso, Sé, Miragaia, São Nicolau e Vitória"), so the union's
 * shared name is used, else the municipality ("Casa da Música, Porto"). The union is then returned as `parish`, for context.
 */
export function placeArea(areas: readonly GeoArea[] | undefined): { area: string | null; parish?: string } {
  const main = areas?.find((a) => a.default) ?? null;
  if (!main) return { area: null };
  const union = parishUnion(main.name);
  if (!union) return { area: main.name };
  const municipality = areas?.find((a) => a.adminLevel === 7 && a !== main)?.name;
  const area = union.shared ?? municipality;
  return area && area !== main.name ? { area, parish: main.name } : { area: main.name };
}
