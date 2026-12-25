/**
 * The half-folded Duo idle as a monitor (Paper MX-AF, after D8): agent sessions as their
 * celestials standing on the horizon above the fold, needs you items below it. Pure; `Monitor`
 * draws it.
 */
import {
  type ApprovalRequest,
  approveLabel,
  type CelestialBody,
  type HarnessKind,
} from "@polaris/protocol";
import { leadStar, sessionCelestial } from "@polaris/ui/celestial";
import { Data, Match } from "effect";
import { answerKeyOf } from "../home/model/answer.ts";
import { grouped } from "../home/model/format.ts";
import type { Home, HomeRow, SessionRow } from "../home/model/home.ts";
import { answersInline, approvalDetail, quickQuestion } from "../home/model/lines.ts";
import type { Reply } from "../home/model/respond.ts";
import { offersAlwaysAllow } from "../thread/requests.ts";

export type StarTone = "needs-you" | "working";

/** One celestial on the horizon: needs you reads by its amber label, never a halo. */
export interface Star {
  readonly key: string;
  readonly label: string;
  readonly tone: StarTone;
  readonly body: CelestialBody;
  readonly harness: HarnessKind | null;
  /** A lead's star is drawn smaller and labelled with its task count. */
  readonly lead: { readonly hostId: string; readonly constellationId: string } | null;
  readonly working: boolean;
  /** Its centre, 0–1 across the sky. */
  readonly x: number;
}

/** The longest label that still fits its slot on the horizon. */
const LABEL_LIMIT = 18;

/** "Polaris planning" → "polaris-planning", as MX-AF labels its celestials. */
export const starLabel = (title: string): string => {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

  if (slug === "") return "untitled";

  return slug.length > LABEL_LIMIT ? `${slug.slice(0, LABEL_LIMIT - 1)}…` : slug;
};

/** Each celestial's slot on the horizon is this wide at least, so labels never collide. */
export const STAR_SLOT = 120;

/** How many celestials fit a sky this wide; the rest of a busy night stays on Home. */
export const starLimit = (width: number): number => Math.max(1, Math.floor(width / STAR_SLOT));

const starOf = (row: HomeRow, tone: StarTone) =>
  row.kind === "session"
    ? {
        key: row.key,
        label: starLabel(row.session.title),
        tone,
        body: sessionCelestial(row.session.celestial),
        harness: row.session.harness,
        lead: null,
        working: row.session.state === "working",
      }
    : {
        key: row.key,
        label: starLabel(row.constellation.name),
        tone,
        body: leadStar(row.lead?.celestial),
        harness: row.lead?.harness ?? null,
        lead: { hostId: row.hostId, constellationId: String(row.constellation.id) },
        working: row.lead?.state === "working",
      };

/** Needs you first, then working, spaced evenly along the horizon. */
export const starsOf = (home: Home, limit: number): ReadonlyArray<Star> => {
  const lit = [
    ...home.sections.needsYou.map((row) => starOf(row, "needs-you")),
    ...home.sections.working.map((row) => starOf(row, "working")),
  ].slice(0, Math.max(0, limit));

  return lit.map((star, index) => ({ ...star, x: (index + 0.5) / lit.length }));
};

/** "3 working · 2 need you"; empty when nothing is going on. */
export const skyLine = (home: Home) => ({
  working: home.working === 0 ? "" : `${home.working} working`,
  needsYou: home.needsYou === 0 ? "" : `${home.needsYou} need${home.needsYou === 1 ? "s" : ""} you`,
});

/** Night is 22:00 to 6:00 on this iPhone: the targets dim, as the Duo stands on a nightstand. */
export const isNight = (hour: number): boolean => hour >= 22 || hour < 6;

/** The targets below the fold: needs you rows that can be answered here. */
export const targetsOf = (home: Home, limit: number): ReadonlyArray<SessionRow> =>
  home.sections.needsYou.filter((row) => row.approval !== null).slice(0, limit);

/** Under the targets when more need you than fit: the rest wait on Home. */
export const moreLine = (more: number): string => `${grouped(more)} more on Home`;

/** When nothing that needs you can be answered here: it all waits on Home. */
export const onHomeLine = (count: number): string => `${grouped(count)} on Home`;

/** Below the fold (17-11): one decision from the same counts the sky line reads. */
export type Below<R> = Data.TaggedEnum<{
  /** Nothing is going on. */
  Blank: Record<never, never>;
  /** Sessions are working and nothing needs you. */
  Calm: Record<never, never>;
  /** Some need you, none answerable here (no approval on the row). */
  OnHome: { readonly needsYou: number };
  Cards: { readonly targets: ReadonlyArray<R>; readonly needsYou: number; readonly more: number };
}>;

interface BelowDefinition extends Data.TaggedEnum.WithGenerics<1> {
  readonly taggedEnum: Below<this["A"]>;
}

export const Below = Data.taggedEnum<BelowDefinition>();

export const belowOf = <R>(input: {
  readonly targets: ReadonlyArray<R>;
  readonly needsYou: number;
  readonly working: number;
}): Below<R> => {
  const { targets, needsYou, working } = input;

  if (targets.length > 0)
    return Below.Cards({ targets, needsYou, more: Math.max(0, needsYou - targets.length) });

  if (needsYou > 0) return Below.OnHome({ needsYou });

  return working > 0 ? Below.Calm() : Below.Blank();
};

/**
 * A card's answer is keyed by its request, as Home's (18-1): a session's next request starts
 * unanswered, and one already answered can't be sent again while the feed still lists it.
 */
export const targetKeyOf = (row: Pick<SessionRow, "hostId">, approval: ApprovalRequest) =>
  answerKeyOf(row.hostId, approval.sessionId, approval.id);

/** The verb before a permission's command in its well ("Wants to run cargo build"). */
export const wantsLine = (kind: Exclude<ApprovalRequest["kind"], "question" | "secret">): string =>
  Match.value(kind).pipe(
    Match.when("grant", () => "Wants extra access for"),
    Match.when("command", () => "Wants to run"),
    Match.when("file-change", () => "Wants to change"),
    Match.when("tool", () => "Wants to use"),
    Match.when("app", () => "Wants to use"),
    Match.when("headed-input", () => "Wants mouse and keyboard in"),
    Match.when("computer-use", () => "Wants computer use for"),
    Match.exhaustive
  );

/** The detail after "Wants to run": the verb already says it's a command, so no "$ ". */
export const wantsDetail = (text: string): string => text.replace(/^\$ /, "");

export interface Choice {
  readonly label: string;
  readonly reply: Reply;
}

/** What the hero offers in place: a question's first choices, or once and, where it may, always. */
export const choicesOf = (approval: ApprovalRequest): ReadonlyArray<Choice> => {
  if (approval.kind === "question")
    return (quickQuestion(approval)?.choices ?? [])
      .slice(0, 2)
      .map((text) => ({ label: text, reply: { kind: "answer", text } }));

  return answersInline(approvalDetail(approval))
    ? [
        { label: approveLabel(approval), reply: { kind: "approve" } },
        ...(offersAlwaysAllow(approval)
          ? [{ label: "Always here", reply: { kind: "always" } } as const]
          : []),
      ]
    : [];
};
