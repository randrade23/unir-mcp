import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { restoreAccents } from "../src/lib/accents.js";
import { fixtureHub, NOW, PLANNER_PLANS } from "./helpers.js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

describe("restoreAccents", () => {
  it("takes the accented spelling of a word from the sources, word by word", () => {
    expect(restoreAccents("Porto Campanha", ["Porto", "Campanhã"])).toBe("Porto Campanhã");
    expect(restoreAccents("Estacao de Sao Bento", ["Estação", "São Bento (Metro)"])).toBe("Estação de São Bento");
  });

  it("keeps the casing of the word it replaces", () => {
    expect(restoreAccents("PORTO CAMPANHA", ["Campanhã"])).toBe("PORTO CAMPANHÃ");
    expect(restoreAccents("campanha", ["Campanhã"])).toBe("campanhã");
  });

  it("matches whole words only", () => {
    expect(restoreAccents("Campanhas", ["Campanhã"])).toBe("Campanhas");
    expect(restoreAccents("Rio Tinto", ["Rio Tinto"])).toBe("Rio Tinto");
  });

  it("leaves a word alone when the sources disagree on its accents", () => {
    expect(restoreAccents("Pais", ["País", "Païs"])).toBe("Pais");
  });

  it("never removes or changes accents that are already there", () => {
    expect(restoreAccents("Campanhã Estacao", ["Campanha", "Estação"])).toBe("Campanhã Estação");
    expect(restoreAccents("Maia", [])).toBe("Maia");
  });
});

describe("geocoder accents through the API", () => {
  const app = (geocode: unknown[]) => {
    const { hub } = fixtureHub({ "/motis/geocode": geocode, "/53JAZ/plans": PLANNER_PLANS, "/53JAZ/eta": [] });
    return createApp({ hub, now: () => NOW });
  };
  const get = async (a: ReturnType<typeof app>, path: string): Promise<Json> => (await a.request(path)).json();

  // What the hub answers for "Porto Campanhã": the stop comes from GTFS without accents, its areas keep them.
  const campanha = {
    id: "stop-1",
    name: "Porto Campanha",
    type: "STOP",
    lat: 41.2618,
    lon: -8.6162,
    areas: [
      { name: "Portugal", adminLevel: 2 },
      { name: "Porto", adminLevel: 7 },
      { name: "Campanhã", adminLevel: 8, default: true },
    ],
  };

  it("restores the accents from the hit's own areas", async () => {
    const body = await get(app([campanha]), "/stops?near=Porto%20Campanha");
    expect(body.place).toMatchObject({ name: "Porto Campanhã", area: "Campanhã", source: "geocoder" });
  });

  it("restores them from another answer at the same spot", async () => {
    const stop = { name: "Estacao de Campanha", lat: 41.2618, lon: -8.6162 };
    const place = { name: "Campanhã", lat: 41.2619, lon: -8.6163 };
    const body = await get(app([stop, place]), "/stops?near=Estacao%20Campanha");
    expect(body.place.name).toBe("Estacao de Campanhã");
    expect(body.otherPlaces).toEqual([expect.objectContaining({ name: "Campanhã" })]);
  });

  it("restores them from a UNIR stop in the same spot (here Castêlo da Maia)", async () => {
    const body = await get(app([{ name: "Castelo da Maia Metro", lat: 41.2618, lon: -8.6162 }]), "/stops?near=Castelo%20da%20Maia");
    expect(body.place.name).toBe("Castêlo da Maia Metro");
  });

  it("does not borrow from data further away than a few hundred metres", async () => {
    const body = await get(app([{ name: "Castelo da Maia Metro", lat: 41.2618 + 0.01, lon: -8.6162 }]), "/stops?near=Castelo%20da%20Maia");
    expect(body.place.name).toBe("Castelo da Maia Metro");
  });

  it("names the place with its accents in plan_trip too", async () => {
    // The origin has no UNIR stop within walking distance: the error still names the place, with its accent.
    const res = await app([campanha]).request("/plan?from=Porto%20Campanha&to=prg:mai:518&after=07:55&date=2026-12-08");
    const text = JSON.stringify(await res.json());
    expect(text).toContain("Porto Campanhã");
    expect(text).not.toContain("Porto Campanha");
  });
});
