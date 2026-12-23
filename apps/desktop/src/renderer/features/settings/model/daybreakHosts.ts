/**
 * One rule for a saved Daybreak pick (ADR 0147): it is never written to a Host whose Daemon lacks
 * `session.daybreak-choices`, which would drop the field and run the Model without it. Suggested
 * Replies there use Automatic; the Reviewer, walkthrough and Workspace overrides keep their own.
 */
import { Match } from "effect";
import { type Capability, normalizedPick } from "@polaris/protocol";
import type { SuggestedRepliesPref } from "../../../../shared/contract.ts";
import { serialList } from "../../empty/model.ts";
import {
  type Choice,
  type HostReviewer,
  sameChoice,
  type Settings,
  sharedDefault,
  type SharedDefault,
  sharedWalkthrough,
  walkthroughOf,
  withWalkthrough,
} from "./reviewer.ts";

export const asksDaybreak = (choice: Choice | null): boolean => choice?.daybreak === true;

export const takesDaybreakChoices = (capabilities: ReadonlyArray<Capability>): boolean =>
  capabilities.includes("session.daybreak-choices");

/** The user's Suggested Replies as this Host should hold them. */
export const repliesFor = (
  capabilities: ReadonlyArray<Capability>,
  user: SuggestedRepliesPref
): SuggestedRepliesPref => {
  if (user.fallback === null) return user;

  // The Host maps a retired Daybreak id forward, so it is compared and sent that way.
  const fallback = normalizedPick(user.fallback);

  return asksDaybreak(fallback) && !takesDaybreakChoices(capabilities)
    ? { ...user, fallback: null }
    : { ...user, fallback };
};

/** `next` for a Host without `session.daybreak-choices`: each Daybreak pick stays what `current` has. */
export const withoutDaybreakPicks = (next: Settings, current: Settings): Settings => {
  const workspaces = Object.entries(next.workspaces).flatMap(([id, choice]) => {
    const kept = asksDaybreak(choice) ? current.workspaces[id] : choice;

    return kept === undefined ? [] : [[id, kept] as const];
  });

  const settings: Settings = {
    ...next,
    default: asksDaybreak(next.default) ? current.default : next.default,
    workspaces: Object.fromEntries(workspaces),
  };

  return asksDaybreak(walkthroughOf(next).choice)
    ? withWalkthrough(settings, { choice: walkthroughOf(current).choice })
    : settings;
};

export type LeftOut = "reviewer" | "walkthrough" | "both" | "replies";

const LEFT_OUT: Readonly<
  Record<LeftOut, { readonly cant: string; readonly one: string; readonly many: string }>
> = {
  reviewer: {
    cant: "review",
    one: "keeps the reviewer it has",
    many: "keep the reviewers they have",
  },
  walkthrough: {
    cant: "write walkthroughs",
    one: "keeps the model it has",
    many: "keep the models they have",
  },
  both: {
    cant: "review",
    one: "keeps the reviewer and walkthrough it has",
    many: "keep the reviewers and walkthroughs they have",
  },
  replies: { cant: "write replies", one: "uses Automatic", many: "use Automatic" },
};

/** The quiet line naming the Hosts a Daybreak pick isn't written to; null when it reaches all. */
export const leftOutLine = (what: LeftOut, hosts: ReadonlyArray<string>): string | null => {
  if (hosts.length === 0) return null;
  const { cant, one, many } = LEFT_OUT[what];

  return hosts.length === 1
    ? `The daemon on ${serialList(hosts)} can't ${cant} with Daybreak yet, so it ${one}.`
    : `The daemons on ${serialList(hosts)} can't ${cant} with Daybreak yet, so they ${many}.`;
};

/** A Host whose Daemon can't save a Daybreak pick, as the page names it. */
export interface OlderHost {
  readonly key: string;
  readonly label: string;
}

/** The Reviewer page's line: which older Hosts keep something else than the shared Daybreak pick. */
export const reviewerLeftOut = (
  reviewers: Readonly<Record<string, HostReviewer>>,
  older: ReadonlyArray<OlderHost>
): string | null => {
  const all = Object.values(reviewers);
  const { choice } = sharedDefault(all);
  const walkthrough = sharedWalkthrough(all);

  const keeping = (shared: Choice | null, own: (settings: Settings) => Choice | null) =>
    asksDaybreak(shared)
      ? older.filter(({ key }) => {
          const held = reviewers[key];

          return held?.kind === "loaded" && !sameChoice(own(held.settings), shared);
        })
      : [];

  const reviewer = keeping(choice, (s) => s.default);

  const written = walkthrough.enabled
    ? keeping(walkthrough.choice, (s) => walkthroughOf(s).choice)
    : [];

  const labels = older.filter((h) => reviewer.includes(h) || written.includes(h));

  const what = Match.value([reviewer.length > 0, written.length > 0] as const).pipe(
    Match.when([true, true], () => "both" as const),
    Match.when([false, true], () => "walkthrough" as const),
    Match.orElse(() => "reviewer" as const)
  );

  return leftOutLine(
    what,
    labels.map((h) => h.label)
  );
};

/** `sharedDefault`, where an older Host keeping its own Reviewer isn't a difference. */
export const sharedReviewer = (
  reviewers: Readonly<Record<string, HostReviewer>>,
  older: ReadonlyArray<OlderHost>
): SharedDefault => {
  const shared = sharedDefault(Object.values(reviewers));

  if (!asksDaybreak(shared.choice)) return shared;

  return sharedDefault(
    Object.entries(reviewers).flatMap(([key, r]) => (older.some((h) => h.key === key) ? [] : [r]))
  );
};
