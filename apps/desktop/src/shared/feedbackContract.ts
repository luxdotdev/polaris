/**
 * Feedback over IPC (ADR 0145, ENG-1674): the dialog asks main for the always-sent context, then
 * sends a draft that main builds, signs and posts. "What's sent" rows come from the same payload.
 */
import {
  CrashSignature,
  type FeedbackContext,
  FEEDBACK_TEXT_MAX_LENGTH,
  type FeedbackPowPayload,
  FeedbackView,
  formatCrashSignature,
} from "@polaris/feedback";
import { Match, Schema } from "effect";

/** What the person chose in the dialog; main turns it into a `FeedbackRequest`. */
export const FeedbackDraft = Schema.Struct({
  text: Schema.String.check(Schema.isMaxLength(FEEDBACK_TEXT_MAX_LENGTH)),
  view: FeedbackView,
  includeDiagnostics: Schema.Boolean,
  anonymous: Schema.Boolean,
  crashSignature: Schema.optionalKey(CrashSignature),
});

export type FeedbackDraft = typeof FeedbackDraft.Type;

/** Why an over-cap diagnostics bundle is left out, in the dialog's and the toast's words. */
export const DIAGNOSTICS_TOO_LARGE = "over 2 MB";

export const FeedbackRequestInputs = {
  "feedback.context": Schema.Struct({}),
  "feedback.send": FeedbackDraft,
} as const;

/** The signed-in Polaris Cloud Account Feedback is sent as, by what the dialog calls it. */
export interface FeedbackAccountView {
  readonly label: string;
}

/** The always-sent fields except the view, and the Account (null when signed out). */
export interface FeedbackContextView {
  readonly context: Omit<FeedbackContext, "view">;
  readonly account: FeedbackAccountView | null;
  /** Whether the diagnostics bundle fits the 2 MB cap now; over it, it is left out. */
  readonly diagnosticsFit: boolean;
}

/** Sent: the Feedback's id, and the Account a reply goes to (null when anonymous). */
export interface FeedbackSent {
  readonly id: string;
  readonly replyTo: string | null;
  /** Why ticked diagnostics weren't attached (too large, or the upload failed); null otherwise. */
  readonly diagnosticsMissing: string | null;
}

export type FeedbackRequestOutputs = {
  readonly "feedback.context": FeedbackContextView;
  readonly "feedback.send": FeedbackSent;
};

/** The parts of a payload "What's sent" describes; the preview and the sent request both fit. */
export type WhatsSentSource = Pick<FeedbackPowPayload, "text" | "context" | "crashSignature"> & {
  readonly sender: { readonly kind: "anonymous" | "account" };
  readonly diagnostics?: unknown;
  /** Ticked, but left out: the reason the row gives. */
  readonly diagnosticsLeftOut?: string;
};

export interface WhatsSentRow {
  readonly label: string;
  readonly value: string;
}

const osName = (os: FeedbackContext["os"]) =>
  Match.value(os).pipe(
    Match.when("darwin", () => "macOS"),
    Match.when("linux", () => "Linux"),
    Match.orElse(() => "Windows")
  );

const VIEW_NAMES: Readonly<Record<FeedbackContext["view"], string>> = {
  orchestrate: "Orchestrate",
  review: "Review",
  edit: "Edit",
  constellation: "Constellation",
  data: "Data",
  traces: "Traces",
  requests: "Requests",
  vulnerabilities: "Vulnerabilities",
  exposure: "Exposure",
  settings: "Settings",
  onboarding: "Onboarding",
  other: "Other",
};

const characters = (n: number) =>
  `your text, ${n.toLocaleString("en-US")} character${n === 1 ? "" : "s"}`;

/** One row per field that leaves the machine, in the order the dialog lists them. */
export const whatsSent = (
  payload: WhatsSentSource,
  account: FeedbackAccountView | null
): ReadonlyArray<WhatsSentRow> => {
  const { context } = payload;
  const channel = context.channel === "nightly" ? "Nightly" : "Stable";

  const rows: Array<WhatsSentRow> = [
    { label: "message", value: characters(payload.text.length) },
    { label: "polaris", value: `${context.appVersion} · ${channel}` },
    {
      label: "system",
      value: `${osName(context.os)} · ${context.arch} · ${context.performanceClass}`,
    },
    { label: "view", value: VIEW_NAMES[context.view] },
  ];

  if (payload.crashSignature !== undefined)
    rows.push({ label: "crash", value: formatCrashSignature(payload.crashSignature) });

  if (payload.diagnostics !== undefined)
    rows.push({ label: "diagnostics", value: "recent logs and crash signatures, paths removed" });

  if (payload.diagnosticsLeftOut !== undefined)
    rows.push({ label: "diagnostics", value: `not attached: ${payload.diagnosticsLeftOut}` });

  rows.push({
    label: "account",
    value: payload.sender.kind === "account" && account !== null ? account.label : "anonymous",
  });

  return rows;
};

/** The dialog's preview: the payload main will build for this draft, before it is signed. */
export const previewSource = (draft: FeedbackDraft, view: FeedbackContextView): WhatsSentSource => {
  const preview: WhatsSentSource = {
    text: draft.text,
    context: { ...view.context, view: draft.view },
    sender: { kind: draft.anonymous || view.account === null ? "anonymous" : "account" },
  };

  const { crashSignature } = draft;
  const crashed = crashSignature === undefined ? preview : { ...preview, crashSignature };

  if (!draft.includeDiagnostics) return crashed;

  return view.diagnosticsFit
    ? { ...crashed, diagnostics: true }
    : { ...crashed, diagnosticsLeftOut: DIAGNOSTICS_TOO_LARGE };
};
