/** The view's words for frameworks, sign-in, probe answers and the panel's summary sentence. */
import type {
  ExposureRoute,
  ProbeOutcome,
  RouteProbe,
  ScanLimit,
  ServiceFramework,
  SignIn,
} from "@polaris/protocol";
import { Match } from "effect";
import { plural } from "../../../shell/copy.ts";
import type { ServiceCounts } from "./routes.ts";

export const FRAMEWORKS: Readonly<Record<ServiceFramework, string>> = {
  next: "Next.js",
  hono: "Hono",
  express: "Express",
  effect: "Effect",
  fastify: "Fastify",
  koa: "Koa",
  nest: "NestJS",
  docker: "Dockerfile",
};

/** What the Daemon maps Services from (apps/daemon/src/exposure/scan/services.ts). */
export const RECOGNISED = ["next", "hono", "express", "effect", "fastify", "koa", "nest"] as const;

export const frameworkLabel = (frameworks: ReadonlyArray<ServiceFramework>) =>
  frameworks.map((f) => FRAMEWORKS[f]).join(" · ");

export const SIGN_IN: Readonly<Record<SignIn, string>> = {
  required: "signed in",
  public: "anyone",
  unclear: "unclear",
};

/** The status, or the word for an answer with none. */
export const probeStatus = (probe: RouteProbe): string =>
  Match.value(probe.outcome).pipe(
    Match.when("unreachable", () => "no answer"),
    Match.when("awaiting-approval", () => "waiting"),
    Match.when("denied", () => "not allowed"),
    Match.when("skipped", () => "not sent"),
    Match.orElse(() => (probe.status === null ? "no status" : String(probe.status)))
  );

const OUTCOME: Readonly<Record<ProbeOutcome, string>> = {
  open: "without signing in",
  "sign-in": "asks for sign-in",
  "not-found": "not found",
  error: "an error",
  unreachable: "no answer",
  "awaiting-approval": "waiting on an Origin Approval",
  denied: "the Origin Approval was refused",
  skipped: "not sent",
};

/** "Code: signed in · Probe: 200 without signing in", a differing row's second line. */
export const differsLine = (route: ExposureRoute) => {
  const probe = route.probe;

  const answer =
    probe === null
      ? "not probed"
      : probe.status === null
        ? OUTCOME[probe.outcome]
        : `${probe.status} ${OUTCOME[probe.outcome]}`;

  return `Code: ${SIGN_IN[route.signIn]} · Probe: ${answer}`;
};

/** "4 confirmed by a probe, 1 not yet probed and 3 writes (never probed)". */
const breakdown = (c: ServiceCounts) => {
  const parts = [
    `${c.confirmed} confirmed by a probe`,
    c.unprobed === 0 ? null : `${c.unprobed} not yet probed`,
    c.unsettled === 0 ? null : `${c.unsettled} probed without a clear answer`,
    c.writes === 0 ? null : `${plural(c.writes, "write")} (never probed)`,
  ].filter((p) => p !== null);

  const last = parts.pop();

  return parts.length === 0 ? (last ?? "") : `${parts.join(", ")} and ${last}`;
};

/** The panel's sentence: what anyone can reach, how much a probe confirmed, what differs. */
export const summary = (c: ServiceCounts): string => {
  if (c.routes === 0) return "No routes in the code, so nothing here is reachable from outside.";
  const reach = `Anyone can reach ${c.open} of ${plural(c.routes, "route")} without signing in`;
  const how = c.open === 0 ? "" : `: ${breakdown(c)}`;

  const differ =
    c.differs === 0
      ? ""
      : ` ${plural(c.differs, "route")} ${c.differs === 1 ? "behaves" : "behave"} differently from what the code implies.`;

  return `${reach}${how}.${differ}`;
};

const LIMITS: Readonly<Record<ScanLimit, string>> = {
  routes: "it has more routes than are listed",
  walk: "its router was too large to follow to the end",
  sources: "it has more source files than were read",
  listing: "the checkout has more files than were listed",
  bytes: "its code ran past the scan's size budget",
  timeout: "reading its code took too long",
  memory: "reading its code ran past its memory cap",
  failed: "reading its code failed",
};

/** "Some routes may be missing: reading its code took too long." */
export const incompleteNote = (limits: ReadonlyArray<ScanLimit>) =>
  limits.length === 0
    ? null
    : `Some routes may be missing: ${limits.map((l) => LIMITS[l]).join("; ")}.`;

/** "localhost:4000" for a local origin's scheme-less display; a path stays. */
export const originLabel = (origin: string) => origin.replace(/^https?:\/\//, "");

const LOCAL = /^(localhost|127(?:\.\d+){3}|\[::1\]|0\.0\.0\.0)(?::\d+)?$/i;

/** Local origins are this Host's own; anything else is a Remote Origin. */
export const isLocalOrigin = (origin: string) =>
  LOCAL.test(originLabel(origin).split("/")[0] ?? "");
