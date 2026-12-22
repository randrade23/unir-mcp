import { describe, expect, it } from "vitest";
import { parishUnion, placeArea } from "../src/lib/areas.js";

describe("parishUnion", () => {
  it("finds unions that list several places, with no shared name", () => {
    for (const name of [
      "Cedofeita, Santo Ildefonso, Sé, Miragaia, São Nicolau e Vitória",
      "Lordelo do Ouro e Massarelos",
      "Gondomar (São Cosme), Valbom e Jovim",
      "União das freguesias de Anta e Guetim",
    ]) {
      expect(parishUnion(name), name).toEqual({ shared: null });
    }
  });

  it("keeps the name the members share when only the brackets list them", () => {
    expect(parishUnion("Bougado (São Martinho e Santiago)")).toEqual({ shared: "Bougado" });
    expect(parishUnion("União das Freguesias de Coronado (São Romão e São Mamede)")).toEqual({ shared: "Coronado" });
  });

  it("leaves single parishes alone, brackets included", () => {
    for (const name of ["Cidade da Maia", "Espinho", "Baguim do Monte (Rio Tinto)", "São Mamede de Infesta"]) expect(parishUnion(name), name).toBeNull();
  });
});

describe("placeArea", () => {
  const areas = (parish: string, municipality = "Porto") => [
    { name: "Portugal", adminLevel: 2 },
    { name: "Porto", adminLevel: 6 },
    { name: municipality, adminLevel: 7 },
    { name: parish, adminLevel: 8, default: true },
  ];

  it("names a place in a union of parishes by its municipality, keeping the union as parish", () => {
    expect(placeArea(areas("Cedofeita, Santo Ildefonso, Sé, Miragaia, São Nicolau e Vitória"))).toEqual({
      area: "Porto",
      parish: "Cedofeita, Santo Ildefonso, Sé, Miragaia, São Nicolau e Vitória",
    });
    expect(placeArea(areas("Matosinhos e Leça da Palmeira", "Matosinhos"))).toEqual({ area: "Matosinhos", parish: "Matosinhos e Leça da Palmeira" });
  });

  it("uses the shared name of a union when it has one", () => {
    expect(placeArea(areas("Bougado (São Martinho e Santiago)", "Trofa"))).toEqual({ area: "Bougado", parish: "Bougado (São Martinho e Santiago)" });
  });

  it("keeps a single parish, and the union when there is no municipality to fall back on", () => {
    expect(placeArea(areas("Campanhã"))).toEqual({ area: "Campanhã" });
    expect(placeArea([{ name: "Glória e Vera Cruz", adminLevel: 8, default: true }])).toEqual({ area: "Glória e Vera Cruz" });
    expect(placeArea(undefined)).toEqual({ area: null });
    expect(placeArea([{ name: "Porto", adminLevel: 7 }])).toEqual({ area: null });
  });
});
