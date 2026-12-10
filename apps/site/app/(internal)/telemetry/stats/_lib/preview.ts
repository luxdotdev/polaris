/**
 * The admin preview of /stats (ENG-1389): W2's views with the floor off and an origin filter,
 * and where the public page stands against its gate.
 */
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Option, Schema } from "effect";
import { deployment, emit, errorInfo } from "../../../../../lib/log";
import {
  ORIGINS,
  PUBLIC_FLOOR,
  publicSnapshot,
  statsGateOpen,
  statsSnapshotFor,
  type StatsOptions,
  type StatsOrigin,
  type StatsSnapshot,
} from "../../../../../lib/stats";
import { requireAdmin } from "../../../../../lib/telemetry/adminSession";

export const PREVIEW_PATH = "/telemetry/stats";

/** Seeded backfill shows unless the admin narrows it. */
export const DEFAULT_ORIGIN: StatsOrigin = "both";

/** Every group is named, however few Hosts used it. */
export const previewOptions = (origin: StatsOrigin): StatsOptions => ({ floor: 0, origin });

export const previewBase = (origin: StatsOrigin): string => `${PREVIEW_PATH}/${origin}`;

const decodeOrigin = Schema.decodeUnknownOption(Schema.Literals(ORIGINS));

export const parseOrigin = (value: string): StatsOrigin | null =>
  Option.getOrNull(decodeOrigin(value));

const cache = new Map<string, Promise<StatsSnapshot | null>>();

/** One snapshot per origin per UTC day; a missing source or a failed build isn't kept. */
export const previewSnapshot = (origin: StatsOrigin): Promise<StatsSnapshot | null> => {
  const env = process.env;

  const key = JSON.stringify([
    new Date().toISOString().slice(0, 10),
    origin,
    env.TELEMETRY_AXIOM_DATASET,
    env.AXIOM_QUERY_DOMAIN,
    env.AXIOM_ORG_ID,
    Boolean(env.TELEMETRY_AXIOM_QUERY_TOKEN),
  ]);

  const hit = cache.get(key);

  if (hit !== undefined) return hit;

  const snapshot = statsSnapshotFor(previewOptions(origin), env).then(
    (value) => {
      if (value === null) cache.delete(key);

      return value;
    },
    (error) => {
      cache.delete(key);
      void emit(
        {
          ...deployment(env),
          _time: new Date().toISOString(),
          event: "stats_preview_source_failed",
          origin,
          error: errorInfo(error),
        },
        "error",
        env
      );

      return null;
    }
  );

  cache.set(key, snapshot);

  return snapshot;
};

/** Where the public page stands: its gate, and the live Hosts it counts. */
export type PublicStatus =
  | { readonly configured: false; readonly sourceFailed?: true }
  | {
      readonly configured: true;
      readonly open: boolean;
      readonly hosts: number;
      readonly needed: number;
      readonly through: string;
      readonly sample: boolean;
    };

export const publicStatusOf = (snapshot: StatsSnapshot | null): PublicStatus =>
  snapshot === null
    ? { configured: false }
    : {
        configured: true,
        open: statsGateOpen(snapshot),
        hosts: snapshot.latestDayHosts,
        needed: PUBLIC_FLOOR,
        through: snapshot.through,
        sample: snapshot.sample,
      };

export const publicStatus = (): Promise<PublicStatus> =>
  publicSnapshot().then(publicStatusOf, () => ({ configured: false, sourceFailed: true }));

export interface Preview {
  readonly origin: StatsOrigin;
  readonly snapshot: StatsSnapshot | null;
}

/** What every preview page does first: the admin gate, then the origin from the path. */
export async function preview(params: Promise<{ readonly origin: string }>): Promise<Preview> {
  await requireAdmin();
  const origin = parseOrigin((await params).origin);

  if (origin === null) notFound();

  return { origin, snapshot: await previewSnapshot(origin) };
}

/** Behind the gate, like the dashboards' metadata, so a 404 never names the page. */
export const previewMetadata = (view: string) => async (): Promise<Metadata> => {
  await requireAdmin();

  return {
    title: `${view} · Public stats · Product telemetry`,
    robots: { index: false, follow: false },
  };
};
