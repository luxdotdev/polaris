/**
 * Feedback over IPC (ADR 0150, ENG-1674): the dialog asks main for the always-sent context, then
 * sends a draft that main builds, signs and posts. "What's sent" rows come from the same payload.
 */
import {
  CrashOrigin,
  CrashSignature,
  type FeedbackContext,
  type FeedbackPowPayload,
  FEEDBACK_SCHEMA_VERSION,
  FeedbackText,
  FeedbackView,
  formatCrashSignature,
} from "@polaris/feedback";
import { Match, Schema } from "effect";

/** Who the dialog showed it is sent as: anonymous, or exactly the Account with this id. */
export const FeedbackDraftSender = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("anonymous") }),
  Schema.Struct({
    kind: Schema.Literal("account"),
    accountId: Schema.String.check(Schema.isMinLength(1)),
  }),
]);

export type FeedbackDraftSender = typeof FeedbackDraftSender.Type;

/** What the person chose in the dialog; main turns it into a `FeedbackRequest`. */
export const FeedbackDraft = Schema.Struct({
  text: FeedbackText,
  view: FeedbackView,
  includeDiagnostics: Schema.Boolean,
  sender: FeedbackDraftSender,
  crashSignature: Schema.optionalKey(CrashSignature),
  crashOrigin: Schema.optionalKey(CrashOrigin),
});

export type FeedbackDraft = typeof FeedbackDraft.Type;

/** Why an over-cap diagnostics bundle is left out, in the dialog's and the toast's words. */
export const DIAGNOSTICS_TOO_LARGE = "over 2 MB";

/** The IPC error code when the signed-in Account isn't the one the dialog showed. */
export const FEEDBACK_ACCOUNT_CHANGED = "FeedbackAccountChanged";

export const FeedbackRequestInputs = {
  "feedback.context": Schema.Struct({}),
  "feedback.send": FeedbackDraft,
} as const;

/** The signed-in Polaris Cloud Account Feedback is sent as, by what the dialog calls it. */
export interface FeedbackAccountView {
  /** The Account's id; a send names it, and main refuses it if another Account is signed in. */
  readonly id: string;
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
export type WhatsSentSource = Pick<
  FeedbackPowPayload,
  "text" | "context" | "crashSignature" | "crashOrigin"
> & {
  readonly sender: { readonly kind: "anonymous" | "account" };
  readonly diagnostics?: unknown;
  /** Ticked, but left out: the reason the row gives. */
  readonly diagnosticsLeftOut?: string;
  /** Set once sent; the preview says when it will be. */
  readonly submittedAt?: string;
};

/**
 * Every field of the wire request and the row that lists it; a field missing here is a field
 * "What's sent" doesn't mention.
 */
export const WIRE_FIELD_ROWS = {
  schemaVersion: "format",
  text: "message",
  "sender.kind": "account",
  "sender.statement": "account",
  "context.appVersion": "polaris",
  "context.channel": "polaris",
  "context.client": "client",
  "context.os": "system",
  "context.arch": "system",
  "context.performanceClass": "system",
  "context.view": "view",
  crashSignature: "crash",
  crashOrigin: "crash",
  "diagnostics.bundleId": "diagnostics",
  "diagnostics.sha256Hex": "diagnostics",
  "diagnostics.byteLength": "diagnostics",
  "diagnostics.recentCrashSignatures": "diagnostics",
  submittedAt: "sent at",
  "pow.nonce": "proof of work",
  "pow.difficultyBits": "proof of work",
} as const satisfies Readonly<Record<string, string>>;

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

const clientName = (client: FeedbackContext["client"]) =>
  client === "mobile" ? "Mobile App" : "Desktop App";

const characters = (n: number) =>
  `your text, ${n.toLocaleString("en-US")} character${n === 1 ? "" : "s"}`;

const CRASH_ORIGINS: Readonly<Record<CrashOrigin, string>> = {
  "this-computer": " · this computer",
  host: " · reported by a host",
};

const crashValue = (signature: CrashSignature, origin: CrashOrigin | undefined) =>
  `${formatCrashSignature(signature)}${origin === undefined ? "" : CRASH_ORIGINS[origin]}`;

/** The draft's crash as the request carries it. */
export const crashOf = ({ crashSignature, crashOrigin }: FeedbackDraft) => ({
  ...(crashSignature !== undefined && { crashSignature }),
  ...(crashOrigin !== undefined && { crashOrigin }),
});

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
    { label: "client", value: clientName(context.client) },
    {
      label: "system",
      value: `${osName(context.os)} · ${context.arch} · ${context.performanceClass}`,
    },
    { label: "view", value: VIEW_NAMES[context.view] },
  ];

  if (payload.crashSignature !== undefined)
    rows.push({ label: "crash", value: crashValue(payload.crashSignature, payload.crashOrigin) });

  if (payload.diagnostics !== undefined)
    rows.push({
      label: "diagnostics",
      value: "recent Polaris log lines and crash signatures; paths, emails and hostnames removed",
    });

  if (payload.diagnosticsLeftOut !== undefined)
    rows.push({ label: "diagnostics", value: `not attached: ${payload.diagnosticsLeftOut}` });

  rows.push({
    label: "account",
    value: payload.sender.kind === "account" && account !== null ? account.label : "anonymous",
  });
  rows.push(
    { label: "sent at", value: payload.submittedAt ?? "the time you press Send" },
    { label: "proof of work", value: "a stamp this computer computes, no identity" },
    { label: "format", value: `Feedback v${FEEDBACK_SCHEMA_VERSION}` }
  );

  return rows;
};

/** The dialog's preview: the payload main will build for this draft, before it is signed. */
export const previewSource = (draft: FeedbackDraft, view: FeedbackContextView): WhatsSentSource => {
  const preview: WhatsSentSource = {
    text: draft.text,
    context: { ...view.context, view: draft.view },
    sender: {
      kind: draft.sender.kind === "account" && view.account !== null ? "account" : "anonymous",
    },
  };

  const crashed = { ...preview, ...crashOf(draft) };

  if (!draft.includeDiagnostics) return crashed;

  return view.diagnosticsFit
    ? { ...crashed, diagnostics: true }
    : { ...crashed, diagnosticsLeftOut: DIAGNOSTICS_TOO_LARGE };
};
