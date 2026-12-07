import { zValidator } from "@hono/zod-validator";
import { Hono, type Context } from "hono";
import { z } from "zod";
import { HubApiError, HubClient } from "./hub/client.js";
import { AppError, badRequest } from "./lib/errors.js";
import { resolveDate } from "./lib/time.js";
import { LineService } from "./services/lines.js";
import { resolveStopId } from "./services/network-index.js";
import { NetworkService } from "./services/network.js";
import { PatternStore } from "./services/patterns.js";

export interface AppDeps {
  hub?: HubClient;
  /** Optional shared secret; when set, requests must send `Authorization: Bearer <token>`. */
  apiToken?: string;
}

const validationHook = (result: { success: boolean; error?: unknown }, c: Context) => {
  if (!result.success) {
    const issues = (result.error as z.ZodError).issues.map((i) => ({ path: i.path.join("."), message: i.message }));
    return c.json({ error: { code: "VALIDATION_ERROR", message: "Invalid request.", details: { issues } } }, 400);
  }
};

function date(input: string | undefined): string {
  try {
    return resolveDate(input);
  } catch (e) {
    throw badRequest("INVALID_DATE", (e as Error).message);
  }
}

export function createApp(deps: AppDeps = {}) {
  const hub = deps.hub ?? new HubClient();
  const network = new NetworkService(hub);
  const patterns = new PatternStore(hub);
  const lines = new LineService(network, patterns);

  const app = new Hono();

  app.onError((err, c) => {
    if (err instanceof AppError) {
      return c.json({ error: { code: err.code, message: err.message, details: err.details } }, err.status);
    }
    if (err instanceof HubApiError) {
      return c.json({ error: { code: "UPSTREAM_ERROR", message: err.message, details: { hubStatus: err.httpStatus } } }, 502);
    }
    if (err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError")) {
      return c.json({ error: { code: "UPSTREAM_TIMEOUT", message: "The TML hub did not answer in time." } }, 504);
    }
    console.error(err);
    return c.json({ error: { code: "INTERNAL", message: "Internal error." } }, 500);
  });

  app.get("/health", (c) => c.json({ ok: true }));

  if (deps.apiToken) {
    app.use("*", async (c, next) => {
      if (c.req.header("authorization") !== `Bearer ${deps.apiToken}`) {
        return c.json({ error: { code: "UNAUTHORIZED", message: "Missing or invalid bearer token." } }, 401);
      }
      await next();
    });
  }

  // ---- stops ----

  app.get(
    "/stops",
    zValidator(
      "query",
      z.object({
        query: z.string().optional(),
        municipality: z.string().optional(),
        near: z.string().optional(),
        radius: z.coerce.number().int().min(50).max(5000).optional(),
        limit: z.coerce.number().int().min(1).max(50).optional(),
      }),
      validationHook,
    ),
    async (c) => {
      const q = c.req.valid("query");
      return c.json(await network.searchStops({ query: q.query, municipality: q.municipality, near: q.near, radiusM: q.radius, limit: q.limit }));
    },
  );

  app.get("/stops/:stop", async (c) => {
    const index = await network.get();
    return c.json({ stop: resolveStopId(index, c.req.param("stop")) });
  });

  // ---- lines ----

  app.get(
    "/lines",
    zValidator(
      "query",
      z.object({
        query: z.string().optional(),
        municipality: z.string().optional(),
        limit: z.coerce.number().int().min(1).max(100).optional(),
      }),
      validationHook,
    ),
    async (c) => {
      const q = c.req.valid("query");
      return c.json(await network.searchLines(q));
    },
  );

  app.get("/lines/:line", zValidator("query", z.object({ date: z.string().optional() }), validationHook), async (c) => {
    return c.json(await lines.detail(c.req.param("line"), date(c.req.valid("query").date)));
  });

  return app;
}
