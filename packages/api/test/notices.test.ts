/** Notices kept by hand: where they show, and that they expire. On made-up notices, not the real data. */
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { NOTICES } from "../src/services/notices-data.js";
import { type Notice, validateNotices } from "../src/services/notices.js";
import { fixtureHub, NOW } from "./helpers.js";

vi.mock("../src/services/notices-data.js", () => {
  const base = { sourceUrl: "https://example.org/n", publishedAt: "2026-12-01" };
  return {
    NOTICES: [
      { ...base, id: "today", text: "Greve hoje.", textEn: "Strike today.", period: { from: "2026-12-07T06:00", until: "2026-12-07T10:00" } },
      { ...base, id: "later", text: "Obras.", textEn: "Works.", period: { from: "2026-12-09T00:00", until: "2026-12-10T00:00" } },
    ],
  };
});

const REF = { text: "Greve hoje.", textEn: "Strike today.", sourceUrl: "https://example.org/n", publishedAt: "2026-12-01" };
const LATER = { ...REF, text: "Obras.", textEn: "Works." };

function setup(now = NOW) {
  const app = createApp({ hub: fixtureHub({ "/53JAZ/alerts": [] }).hub, now: () => now });
  return async (path: string) => {
    const res = await app.request(path);
    expect(res.status, path).toBe(200);
    return ((await res.json()) as { notices?: unknown }).notices;
  };
}

const TRIP = `/trips/${encodeURIComponent("[PLAN1][KONE1]WK:1001:0:1:0755")}`;

describe("notices kept by hand", () => {
  // Monday 7 December, 08:00.
  it("are on every answer about a date they touch, and on no other", async () => {
    const get = setup();
    const stop = "/stops/prg:mar:50/departures";
    for (const path of [stop, "/lines/1001", "/lines/1001/schedule", TRIP, "/vehicles?line=1001", "/plan?from=prg:mar:50&to=prg:mar:40", "/plan-many?from=prg:mar:50&to=prg:mar:40"]) {
      expect(await get(path), path).toEqual([REF]);
    }
    expect(await get(`${stop}?date=2026-12-08`)).toBeUndefined();
    expect(await get(`${stop}?date=2026-12-09`)).toEqual([LATER]);
  });

  it("are on alerts before they start", async () => {
    expect(await setup()("/alerts")).toEqual([REF, LATER]);
  });

  it("expire at `until`, without a deploy", async () => {
    const at = (time: string) => setup(Date.parse(`2026-12-07T${time}:00Z`));
    expect(await at("09:59")("/lines/1001")).toEqual([REF]);
    expect(await at("10:00")("/lines/1001")).toBeUndefined();
    expect(await at("10:00")("/alerts")).toEqual([LATER]);
  });
});

it("the real ones are valid", async () => {
  const { NOTICES: real } = await vi.importActual<{ NOTICES: readonly Notice[] }>("../src/services/notices-data.js");
  expect(() => validateNotices(real)).not.toThrow();
});

it("refuses mistakes, unknown keys included", () => {
  const good = NOTICES[0]!;
  expect(() => validateNotices([good])).not.toThrow();
  for (const bad of [
    { sourceUrl: "nope" },
    { publishedAt: "2026-02-30" },
    { text: " " },
    { text: "x".repeat(201) },
    { textEn: undefined },
    { textEn: " " },
    { textEn: "x".repeat(201) },
    { period: undefined },
    { period: { ...good.period, until: good.period.from } },
    { period: { ...good.period, from: "2026-12-31" } },
    { period: { ...good.period, uncertain: true } },
    { expires: "2027-01-01" },
  ]) {
    expect(() => validateNotices([{ ...good, ...bad } as Notice]), JSON.stringify(bad)).toThrow("Invalid service notice");
  }
  expect(() => validateNotices([good, good])).toThrow("repeated id");
});
