/** The frame every dashboard shares: the page tabs, the filters and the data source. */
import { PERFORMANCE_CLASSES } from "@polaris/telemetry";
import type { ReactNode } from "react";
import { devAdmin, SIGN_OUT_PATH } from "../../../../lib/telemetry/adminSession";
import {
  CHANNEL_CHOICES,
  filterParams,
  hrefWith,
  ORIGIN_CHOICES,
  RANGE_CHOICES,
  type DashboardFilters,
} from "../_lib/filters";
import { performanceClassName } from "./labels";
import { Segments } from "./ui";

export const DASHBOARDS = [
  { slug: "latency", title: "Latency" },
  { slug: "budgets", title: "Desktop budgets" },
  { slug: "tokens", title: "Tokens and Models" },
  { slug: "adoption", title: "Feature adoption" },
  { slug: "onboarding", title: "Onboarding" },
  { slug: "crashes", title: "Crashes" },
  { slug: "regressions", title: "Regressions" },
  { slug: "stats", title: "Public stats" },
] as const;

export type DashboardSlug = (typeof DASHBOARDS)[number]["slug"];

export const dashboardPath = (slug: DashboardSlug): string => `/telemetry/${slug}`;

/** Public stats keeps its own origin default (Both), so the dashboards' filters don't follow it. */
const navHref = (slug: DashboardSlug, filters: DashboardFilters | null): string =>
  slug === "stats" || filters === null
    ? dashboardPath(slug)
    : hrefWith(dashboardPath(slug), filters, {}, {});

const ORIGIN_LABELS = { live: "Live", seed: "Seed", both: "Both" } as const;

const CHANNEL_LABELS = { all: "All", stable: "Stable", nightly: "Nightly" } as const;

export interface ShellProps {
  readonly active: DashboardSlug;
  readonly filters: DashboardFilters;
  /** Page-specific params kept when a filter changes. */
  readonly extra?: Readonly<Record<string, string>>;
  readonly source: "axiom" | "fixtures";
  /** Regressions compares both channels, so it has no channel filter. */
  readonly channelFilter?: boolean;
  readonly children: ReactNode;
}

export function Shell({
  active,
  filters,
  extra = {},
  source,
  channelFilter = true,
  children,
}: ShellProps) {
  const path = dashboardPath(active);

  const link = (changes: Readonly<Record<string, string>>) =>
    hrefWith(path, filters, extra, changes);

  const { appVersion: _appVersion, ...retained } = { ...filterParams(filters), ...extra };

  return (
    <ShellFrame active={active} filters={filters} source={source}>
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
        <Segments
          label="Origin"
          options={ORIGIN_CHOICES.map((origin) => ({
            label: ORIGIN_LABELS[origin],
            href: link({ origin }),
            active: filters.origin === origin,
          }))}
        />
        <Segments
          label="Range"
          options={RANGE_CHOICES.map((range) => ({
            label: `${range} days`,
            href: link({ range: String(range) }),
            active: filters.range === range,
          }))}
        />
        {channelFilter ? (
          <Segments
            label="Channel"
            options={CHANNEL_CHOICES.map((channel) => ({
              label: CHANNEL_LABELS[channel],
              href: link({ channel }),
              active: filters.channel === channel,
            }))}
          />
        ) : null}
        <Segments
          label="Performance class"
          options={[
            {
              label: "All",
              href: link({ performanceClass: "" }),
              active: filters.performanceClass === null,
            },
            ...PERFORMANCE_CLASSES.map((performanceClass) => ({
              label: performanceClassName(performanceClass),
              href: link({ performanceClass }),
              active: filters.performanceClass === performanceClass,
            })),
          ]}
        />
        <form action={path} method="get" className="flex items-center gap-2">
          {Object.entries(retained)
            .filter(([, value]) => value !== "")
            .map(([name, value]) => (
              <input key={name} type="hidden" name={name} value={value} />
            ))}
          <label className="text-caption text-text-subtle flex items-center gap-2">
            App version
            <input
              name="appVersion"
              defaultValue={filters.appVersion ?? ""}
              maxLength={64}
              placeholder="All versions"
              autoComplete="off"
              spellCheck={false}
              className="rounded-control bg-surface-sunken text-text-strong w-36 px-2 py-1"
            />
          </label>
          <button
            type="submit"
            className="rounded-control bg-raised-control text-caption px-2 py-1"
          >
            Apply
          </button>
          {filters.appVersion === null ? null : (
            <a href={link({ appVersion: "" })} className="text-caption text-text-subtle underline">
              Clear version
            </a>
          )}
        </form>
      </div>
      <main className="flex flex-col gap-2">{children}</main>
    </ShellFrame>
  );
}

/** The title and the dashboards' tabs, above whatever a page puts under them. */
export function ShellFrame({
  active,
  filters,
  source,
  children,
}: {
  readonly active: DashboardSlug;
  /** The current dashboard filters, which the other tabs keep. */
  readonly filters: DashboardFilters | null;
  readonly source: "axiom" | "fixtures" | null;
  readonly children: ReactNode;
}) {
  return (
    <div className="bg-ground text-body text-text-default min-h-screen font-sans">
      <div className="mx-auto flex max-w-[1240px] flex-col gap-3 px-4 py-5 sm:px-6">
        <header className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <h1 className="text-title text-text-strong">Product telemetry</h1>
            <span className="border-hairline text-caption text-text-subtle rounded-full border px-2 py-0.5">
              Internal
            </span>
            {source === "fixtures" ? (
              <span className="border-hairline text-caption text-text-subtle rounded-full border px-2 py-0.5">
                Seeded fixtures
              </span>
            ) : null}
          </div>
          {devAdmin(process.env) === null ? (
            <form action={SIGN_OUT_PATH} method="post">
              <button
                className="rounded-control text-label text-text-subtle hover:bg-fill-hover hover:text-text-default px-3 py-1.5"
                type="submit"
              >
                Sign out all sessions
              </button>
            </form>
          ) : null}
        </header>
        <nav aria-label="Dashboards" className="border-hairline flex flex-wrap gap-1 border-b pb-2">
          {DASHBOARDS.map((dashboard) => (
            <a
              key={dashboard.slug}
              href={navHref(dashboard.slug, filters)}
              aria-current={dashboard.slug === active ? "page" : undefined}
              className={
                dashboard.slug === active
                  ? "rounded-row bg-fill-selected text-label text-text-strong px-3 py-1.5"
                  : "rounded-row text-label text-text-subtle hover:bg-fill-hover hover:text-text-default px-3 py-1.5"
              }
            >
              {dashboard.title}
            </a>
          ))}
        </nav>
        {children}
      </div>
    </div>
  );
}

export function NotConfigured() {
  return (
    <div className="bg-ground text-body text-text-default min-h-screen p-6">
      <p>
        No telemetry source is configured. Set <code>TELEMETRY_AXIOM_QUERY_TOKEN</code> and{" "}
        <code>TELEMETRY_AXIOM_DATASET</code>.
      </p>
    </div>
  );
}
