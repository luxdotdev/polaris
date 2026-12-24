/**
 * Onboarding's decisions (DESIGN.md, Onboarding): which stage the app opens
 * to, and the lines that say what was found. Pure, so it is unit-tested.
 */
import { harnessEntry, type HostHarnesses, type Workspace } from "@polaris/protocol";
import type { HostView, Plain } from "../../../shared/api.ts";
import type { HostModel } from "../../store/hostModel.ts";
import { olderThanTestedNote } from "../harness/model/options.ts";

/** "unknown" until the settings arrive, so the welcome never flashes for a returning user. */
export type Welcome = "unknown" | "show" | "seen";

/**
 * - `welcome`: O1, full-bleed, before anything else.
 * - `waiting`: no Host has said what it holds yet; the stage stays an empty scene.
 * - `setup`: O2, no Workspace on any Host, or no Host at all (a Windows PC has no local one).
 * - `shell`: the Orchestrator as usual.
 */
export type Stage = "welcome" | "waiting" | "setup" | "shell";

export interface StageInput {
  readonly welcome: Welcome;
  readonly hosts: ReadonlyArray<HostView>;
  /** Whether main has listed the Hosts yet; an empty list before then means nothing. */
  readonly hostsListed: boolean;
  readonly models: Readonly<Record<string, HostModel>>;
}

const shown = (model: HostModel | undefined) =>
  model === undefined ? [] : [...model.workspaces.values()].filter((w) => !w.hidden);

/** Whether a Host's Workspaces are known: synchronized, or painted from the cache. */
const known = (model: HostModel | undefined) =>
  model !== undefined && (model.synchronized || model.fromCache);

export const onboardingStage = ({ welcome, hosts, hostsListed, models }: StageInput): Stage => {
  if (welcome === "show") return "welcome";

  if (hostsListed && hosts.length === 0) return welcome === "seen" ? "setup" : "waiting";

  if (hosts.some((h) => shown(models[h.key]).length > 0)) return "shell";

  return hosts.some((h) => known(models[h.key])) ? "setup" : "waiting";
};

/** Whether the Orchestrator's stage is the setup (no Workspace on any Host). */
export const noWorkspaceAnywhere = (input: Omit<StageInput, "welcome">) =>
  onboardingStage({ ...input, welcome: "seen" }) !== "shell";

export type Availability = Plain<HostHarnesses>;

const harnessName = (kind: string) => harnessEntry(kind)?.name ?? kind;

type Reported = Availability["harnesses"][number];

const named = (harnesses: ReadonlyArray<Reported>) =>
  harnesses.map((h) => {
    const name =
      h.version === null ? harnessName(h.harness) : `${harnessName(h.harness)} ${h.version}`;

    const note = olderThanTestedNote(h.olderThanTested);

    // A comma, not "·": the footer already separates its parts with dots.
    return note === null ? name : `${name}, ${note}`;
  });

/** A Harness this Host has: neither missing nor without a build for it. */
const isInstalled = ({ status }: Reported) =>
  status !== "not-installed" && status !== "unsupported";

/**
 * Installed Harnesses with their versions: "Claude Code 2.1.4", in catalogue order; one older
 * than tested says so, quietly: "Claude Code 2.1.272, older than tested (2.1.283)".
 */
export const installedHarnesses = (availability: Availability | null): ReadonlyArray<string> =>
  named((availability?.harnesses ?? []).filter(isInstalled));

/** The installed Harnesses' names alone: "Claude Code". */
export const installedNames = (availability: Availability | null): ReadonlyArray<string> =>
  (availability?.harnesses ?? []).filter(isInstalled).map((h) => harnessName(h.harness));

export const hostsLine = (count: number) =>
  count === 1 ? "1 host in ~/.ssh/config" : `${count} hosts in ~/.ssh/config`;

/** O1's footer: "Claude Code 2.1.4 · Codex 0.52.0 · 14 hosts in ~/.ssh/config". */
export const foundLine = (availability: Availability | null, sshHosts: number | null): string => {
  const parts = [...installedHarnesses(availability)];

  if (sshHosts !== null && sshHosts > 0) parts.push(hostsLine(sshHosts));

  return parts.length === 0 ? "No agents yet" : parts.join(" · ");
};

/** "A and B", "A, B, and C"; past `max` names, "A, B, and 3 more" (the serial comma). */
export const listed = (names: ReadonlyArray<string>, max = names.length): string => {
  const shown = names.length > max ? [...names.slice(0, max), `${names.length - max} more`] : names;

  return shown.length <= 2
    ? shown.join(" and ")
    : `${shown.slice(0, -1).join(", ")}, and ${shown[shown.length - 1]}`;
};

/** O1's line on what Polaris drives: the Harnesses found here, or the catalogue's first two. */
export const drivesLine = (installed: ReadonlyArray<string>, catalogue: ReadonlyArray<string>) => {
  const names = installed.length > 0 ? installed : catalogue;

  return names.length > 2 ? `${names.slice(0, 2).join(", ")}, and more` : listed(names);
};

/** The Workspace already registered at a path, shown or hidden. */
export const workspaceAt = (model: HostModel | undefined, path: string): Workspace | undefined =>
  model === undefined ? undefined : [...model.workspaces.values()].find((w) => w.path === path);
