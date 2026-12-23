import { describe, expect, it, vi } from "vitest";
import { cachedReady } from "../src/ready.js";

describe("cachedReady", () => {
  it("reports ready and reuses a success for a few seconds", async () => {
    let t = 0;
    const probe = vi.fn(async () => {});
    const ready = cachedReady(probe, { now: () => t });
    expect(await ready()).toEqual({ ready: true });
    t = 4_999;
    await ready();
    expect(probe).toHaveBeenCalledTimes(1);
    t = 5_000;
    await ready();
    expect(probe).toHaveBeenCalledTimes(2);
  });

  it("reports not ready when the probe fails, and retries sooner", async () => {
    let t = 0;
    const probe = vi.fn(async () => {
      throw new Error("ECONNREFUSED");
    });
    const ready = cachedReady(probe, { now: () => t });
    expect(await ready()).toEqual({ ready: false, error: "API unreachable" });
    t = 1_999;
    await ready();
    expect(probe).toHaveBeenCalledTimes(1);
    t = 2_000;
    await ready();
    expect(probe).toHaveBeenCalledTimes(2);
  });

  it("shares one probe between concurrent callers", async () => {
    const probe = vi.fn(async () => {});
    const ready = cachedReady(probe);
    await Promise.all([ready(), ready(), ready()]);
    expect(probe).toHaveBeenCalledTimes(1);
  });
});
