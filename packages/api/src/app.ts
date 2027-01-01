import { zValidator } from "@hono/zod-validator";
import { Hono, type Context } from "hono";
import { routePath } from "hono/route";
import { z } from "zod";
import { HubApiError, HubClient } from "./hub/client.js";
import { AppError, badRequest } from "./lib/errors.js";
import { logRequestError } from "./lib/log.js";
import { isTime, lisbonNow, resolveDate } from "./lib/time.js";
import { AlertService } from "./services/alerts.js";
import { dateToInt, DepartureService } from "./services/departures.js";
import { GtfsStore } from "./services/gtfs.js";
import { LiveService } from "./services/live.js";
import { LineService } from "./services/lines.js";
import { noticeField, upcomingNoticeField } from "./services/notices.js";
import { resolveStopId } from "./services/network-index.js";
import { NetworkService } from "./services/network.js";
import { PlannerService } from "./services/planner.js";
import { EtaStore, VehicleStore } from "./services/realtime.js";
import { stopDirections } from "./services/stop-directions.js";

export interface AppDeps {
  hub?: HubClient;
  /** Optional shared secret; when set, requests must send `Authorization: Bearer <token>`. */
  apiToken?: string;
  /** Clock, for tests. */
  now?: () => number;
}

const timeParam = z.string().refine(isTime, "Expected HH:mm").optional();

const validationHook = (result: { success: boolean; error?: unknown }, c: Context) => {
  if (!result.success) {
    const issues = (result.error as z.ZodError).issues.map((i) => ({ path: i.path.join("."), message: i.message }));
    return c.json({ error: { code: "VALIDATION_ERROR", message: "Invalid request.", details: { issues } } }, 400);
  }
};

function date(input: string | undefined, now: number): string {
  try {
    return resolveDate(input, now);
  } catch (e) {
    throw badRequest("INVALID_DATE", (e as Error).message);
  }
}

export function createApp(deps: AppDeps = {}) {
  const hub = deps.hub ?? new HubClient();
  const now = deps.now ?? Date.now;
  const network: NetworkService = new NetworkService(hub, () => gtfs.get(), now);
  const gtfs: GtfsStore = new GtfsStore(hub, () => network.lotByAgency(), now);
  const lines = new LineService(network, gtfs);
  const etas = new EtaStore(hub);
  const departures = new DepartureService(network, gtfs, etas);
  const live = new LiveService(network, gtfs, etas, new VehicleStore(hub));
  const planner = new PlannerService(network, gtfs, etas);
  const alerts = new AlertService(hub, network);
  const today = () => dateToInt(lisbonNow(now()).date);

  const app = new Hono();

  const started = new WeakMap<Request, number>();
  app.use("*", async (c, next) => {
    started.set(c.req.raw, Date.now());
    await next();
  });
  // Server-side failures are logged as metadata only (see lib/log.ts); never the error object or the URL.
  const fail = (err: unknown, c: Context, status: number) => {
    logRequestError({ route: routePath(c), method: c.req.method, status, durationMs: Date.now() - (started.get(c.req.raw) ?? Date.now()), err });
  };

  app.onError((err, c) => {
    if (err instanceof AppError) {
      if (err.status >= 500) fail(err, c, err.status);
      return c.json({ error: { code: err.code, message: err.message, details: err.details } }, err.status);
    }
    if (err instanceof HubApiError) {
      fail(err, c, 502);
      return c.json({ error: { code: "UPSTREAM_ERROR", message: err.message, details: { hubStatus: err.httpStatus } } }, 502);
    }
    if (err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError")) {
      fail(err, c, 504);
      return c.json({ error: { code: "UPSTREAM_TIMEOUT", message: "The TML hub did not answer in time." } }, 504);
    }
    fail(err, c, 500);
    return c.json({ error: { code: "INTERNAL", message: "Internal error." } }, 500);
  });

  app.get("/health", (c) => c.json({ ok: true }));
  // Liveness only: never touches the hub, so it answers before any timetable is loaded.
  app.get("/healthz", (c) => c.json({ ok: true }));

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
      const result = await network.searchStops({ query: q.query, municipality: q.municipality, near: q.near, radiusM: q.radius, limit: q.limit });
      const dirs = stopDirections(await gtfs.get(), result.stops, today());
      return c.json({ ...result, stops: result.stops.map((s) => ({ ...s, directions: dirs.get(s.id) ?? [] })) });
    },
  );

  app.get("/stops/:stop", async (c) => {
    const index = await network.get();
    const stop = resolveStopId(index, c.req.param("stop"));
    const dirs = stopDirections(await gtfs.get(), [stop], today());
    return c.json({ stop: { ...stop, directions: dirs.get(stop.id) ?? [] } });
  });

  app.get(
    "/stops/:stop/departures",
    zValidator(
      "query",
      z.object({
        date: z.string().optional(),
        after: timeParam,
        line: z.string().optional(),
        limit: z.coerce.number().int().min(1).max(100).optional(),
      }),
      validationHook,
    ),
    async (c) => {
      const q = c.req.valid("query");
      const t = now();
      const day = date(q.date, t);
      return c.json({ ...(await departures.board(c.req.param("stop"), day, { after: q.after, line: q.line, limit: q.limit, now: t })), ...noticeField([day], t) });
    },
  );

  // ---- trips & vehicles ----

  app.get("/trips/:tripId", zValidator("query", z.object({ date: z.string().optional() }), validationHook), async (c) => {
    const t = now();
    const day = date(c.req.valid("query").date, t);
    return c.json({ ...(await live.trip(c.req.param("tripId"), day, t)), ...noticeField([day], t) });
  });

  app.get(
    "/vehicles",
    zValidator("query", z.object({ line: z.string().optional(), vehicleId: z.string().optional() }), validationHook),
    async (c) => {
      const q = c.req.valid("query");
      const t = now();
      return c.json({ ...(await live.vehicles({ line: q.line, vehicleId: q.vehicleId }, t)), ...noticeField([lisbonNow(t).date], t) });
    },
  );

  // ---- lines ----

  app.get("/line-colors", async (c) => c.json(await network.lineColors()));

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

  app.get(
    "/lines/:line/schedule",
    zValidator(
      "query",
      z.object({ date: z.string().optional(), direction: z.coerce.number().int().min(0).max(1).optional(), stop: z.string().optional() }),
      validationHook,
    ),
    async (c) => {
      const q = c.req.valid("query");
      const t = now();
      const day = date(q.date, t);
      return c.json({ ...(await departures.lineSchedule(c.req.param("line"), day, { direction: q.direction, stop: q.stop })), ...noticeField([day], t) });
    },
  );

  app.get("/lines/:line", zValidator("query", z.object({ date: z.string().optional() }), validationHook), async (c) => {
    const t = now();
    const day = date(c.req.valid("query").date, t);
    return c.json({ ...(await lines.detail(c.req.param("line"), day)), ...noticeField([day], t) });
  });

  // ---- trip planning & alerts ----

  app.get(
    "/plan",
    zValidator(
      "query",
      z.object({
        from: z.string().min(1),
        to: z.string().min(1),
        date: z.string().optional(),
        after: timeParam,
        maxTransfers: z.coerce.number().int().min(0).max(3).optional(),
        maxWalk: z.coerce.number().int().min(0).max(2000).optional(),
        limit: z.coerce.number().int().min(1).max(10).optional(),
      }),
      validationHook,
    ),
    async (c) => {
      const q = c.req.valid("query");
      const t = now();
      const day = date(q.date, t);
      return c.json({
        ...(await planner.plan({
          from: q.from,
          to: q.to,
          date: day,
          after: q.after,
          maxTransfers: q.maxTransfers,
          maxWalkM: q.maxWalk,
          limit: q.limit,
          now: t,
        })),
        ...noticeField([day], t),
      });
    },
  );

  app.get(
    "/plan-many",
    zValidator(
      "query",
      z.object({
        from: z.string().min(1),
        // Repeated `to` parameters, one per destination.
        to: z.union([z.string().min(1), z.array(z.string().min(1))]).transform((v) => (Array.isArray(v) ? v : [v])),
        date: z.string().optional(),
        after: timeParam,
        maxTransfers: z.coerce.number().int().min(0).max(3).optional(),
        maxWalk: z.coerce.number().int().min(0).max(2000).optional(),
        limit: z.coerce.number().int().min(1).max(10).optional(),
      }),
      validationHook,
    ),
    async (c) => {
      const q = c.req.valid("query");
      const t = now();
      const day = date(q.date, t);
      return c.json({
        ...(await planner.planMany({
          from: q.from,
          to: q.to,
          date: day,
          after: q.after,
          maxTransfers: q.maxTransfers,
          maxWalkM: q.maxWalk,
          limit: q.limit,
          now: t,
        })),
        ...noticeField([day], t),
      });
    },
  );

  app.get("/alerts", zValidator("query", z.object({ line: z.string().optional(), stop: z.string().optional() }), validationHook), async (c) => {
    const q = c.req.valid("query");
    const t = now();
    return c.json({ ...(await alerts.list({ line: q.line, stop: q.stop, now: t })), ...upcomingNoticeField(t) });
  });

  return app;
}
