/**
 * The Desktop App's Feedback sender (ADR 0145, ENG-1674): builds the `FeedbackRequest`, signs it
 * as the Account unless anonymous, uploads diagnostics only when asked, then posts it. It never
 * reads the telemetry switch or `DO_NOT_TRACK`, and never holds an Installation ID.
 */
import { createHash } from "node:crypto";
import {
  type DiagnosticsBundle,
  type DiagnosticsBundleRef,
  DiagnosticsBundleId,
  FEEDBACK_INGEST_PATH,
  FEEDBACK_ORIGIN,
  FEEDBACK_SCHEMA_VERSION,
  type FeedbackAccepted,
  FeedbackAccepted as FeedbackAcceptedSchema,
  type FeedbackContext,
  type FeedbackError,
  FeedbackErrorBody,
  feedbackErrorFromBody,
  FeedbackInvalidError,
  type FeedbackPowPayload,
  type FeedbackProofOfWork,
  type FeedbackRequest,
  type FeedbackSender,
  type FeedbackSenderIdentity,
  FeedbackUnavailableError,
  decodeFeedbackRequest,
  solveFeedbackProofOfWork,
} from "@polaris/feedback";
import { Effect, Option, Schema } from "effect";
import type {
  FeedbackAccountView,
  FeedbackDraft,
  FeedbackSent,
} from "../../shared/feedbackContract.ts";
import { solveDiagnosticsBundleProofOfWork } from "./bundlePow.ts";

/** The signed-in Account: what the dialog calls it, and a fresh statement to sign with. */
export interface FeedbackAccount extends FeedbackAccountView {
  readonly statement: () => Promise<string>;
}

export interface FeedbackSenderDeps {
  readonly context: () => Omit<FeedbackContext, "view">;
  readonly account: () => FeedbackAccount | null;
  /** The scrubbed log tail and recent Crash Signatures; read only when diagnostics are ticked. */
  readonly diagnostics: () => DiagnosticsBundle;
  readonly fetch: (url: string, init: RequestInit) => Promise<Response>;
  /** Development builds post to the dry-run routes. */
  readonly development: boolean;
  readonly now?: () => Date;
  readonly origin?: string;
  readonly solve?: (payload: FeedbackPowPayload) => Promise<FeedbackProofOfWork>;
  readonly solveBundle?: (ref: DiagnosticsBundleRef) => Promise<FeedbackProofOfWork>;
}

const HOST = new URL(FEEDBACK_ORIGIN).host;

const unreachable = () => new FeedbackUnavailableError({ message: `Polaris can't reach ${HOST}` });

const decodeAccepted = Schema.decodeUnknownOption(FeedbackAcceptedSchema);

const decodeErrorBody = Schema.decodeUnknownOption(FeedbackErrorBody);

/** A response's typed error: the body's when it has one, else by status. */
const errorOf = async (response: Response): Promise<FeedbackError> => {
  const body = decodeErrorBody(await response.json().catch(() => null));

  if (Option.isSome(body)) return feedbackErrorFromBody(body.value);

  return response.status >= 500
    ? new FeedbackUnavailableError({ message: `${HOST} answered ${response.status}` })
    : new FeedbackInvalidError({ message: `${HOST} refused it (${response.status})` });
};

const withJson = (headers: Headers) => {
  headers.set("content-type", "application/json");

  return headers;
};

const post = (
  fetch: FeedbackSenderDeps["fetch"],
  url: string,
  body: Uint8Array | string,
  headers: Headers
) =>
  Effect.tryPromise({
    try: () =>
      fetch(url, {
        method: "POST",
        headers: withJson(headers),
        body,
      }),
    catch: unreachable,
  });

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

export const bundleRef = (bytes: Uint8Array, bundle: DiagnosticsBundle): DiagnosticsBundleRef => {
  const digest = sha256(bytes);

  const ref: DiagnosticsBundleRef = {
    bundleId: DiagnosticsBundleId.make(digest.slice(0, 32)),
    sha256Hex: digest,
    byteLength: bytes.byteLength,
  };

  const { recentCrashSignatures } = bundle;

  return recentCrashSignatures.length === 0 ? ref : { ...ref, recentCrashSignatures };
};

export const createFeedbackSender = (deps: FeedbackSenderDeps) => {
  const origin = deps.origin ?? FEEDBACK_ORIGIN;
  const base = `${origin}${FEEDBACK_INGEST_PATH}${deps.development ? "/dry-run" : ""}`;
  const now = deps.now ?? (() => new Date());
  const solve = deps.solve ?? ((payload) => solveFeedbackProofOfWork(payload));
  const solveBundle = deps.solveBundle ?? solveDiagnosticsBundleProofOfWork;

  const signedAs = (account: FeedbackAccount | null) =>
    Effect.tryPromise({
      try: async (): Promise<FeedbackSenderIdentity> =>
        account === null
          ? { kind: "anonymous" }
          : { kind: "account", statement: await account.statement() },
      catch: () => new FeedbackUnavailableError({ message: "Polaris couldn't sign you in" }),
    });

  const uploadDiagnostics = (statement: string | null) =>
    Effect.gen(function* () {
      const bundle = deps.diagnostics();
      const bytes = new TextEncoder().encode(JSON.stringify(bundle));
      const ref = bundleRef(bytes, bundle);

      const pow = yield* Effect.tryPromise({
        try: () => solveBundle(ref),
        catch: () => new FeedbackInvalidError({ message: "Polaris couldn't prepare diagnostics" }),
      });

      const headers = new Headers({ "feedback-proof": JSON.stringify(pow) });

      if (statement !== null) headers.set("feedback-statement", statement);

      const url = `${base}/diagnostics/${ref.bundleId}`;
      const response = yield* post(deps.fetch, url, bytes, headers);

      if (!response.ok) return yield* Effect.promise(() => errorOf(response)).pipe(Effect.flip);

      return ref;
    });

  /** `FeedbackSender`: posts one built request. */
  const sender: FeedbackSender = {
    send: (request: FeedbackRequest) =>
      Effect.gen(function* () {
        const valid = yield* Effect.try({
          try: () => decodeFeedbackRequest(request),
          catch: () => new FeedbackInvalidError({ message: "Write something to send" }),
        });

        const response = yield* post(deps.fetch, base, JSON.stringify(valid), new Headers());

        if (!response.ok) return yield* Effect.promise(() => errorOf(response)).pipe(Effect.flip);
        const accepted = decodeAccepted(yield* Effect.promise(() => response.json()));

        if (Option.isSome(accepted)) return accepted.value;

        return yield* new FeedbackInvalidError({ message: `${HOST} sent an unexpected answer` });
      }),
  };

  /** Builds, signs and sends one draft; the payload is exactly what "What's sent" describes. */
  const submit = (draft: FeedbackDraft): Effect.Effect<FeedbackSent, FeedbackError> =>
    Effect.gen(function* () {
      const account = draft.anonymous ? null : deps.account();
      const sender_ = yield* signedAs(account);
      const statement = sender_.kind === "account" ? sender_.statement : null;
      const diagnostics = draft.includeDiagnostics ? yield* uploadDiagnostics(statement) : null;

      const base_: FeedbackPowPayload = {
        schemaVersion: FEEDBACK_SCHEMA_VERSION,
        text: draft.text,
        sender: sender_,
        context: { ...deps.context(), view: draft.view },
        submittedAt: now().toISOString(),
      };

      const { crashSignature } = draft;
      const crashed = crashSignature === undefined ? base_ : { ...base_, crashSignature };
      const payload = diagnostics === null ? crashed : { ...crashed, diagnostics };

      const pow = yield* Effect.tryPromise({
        try: () => solve(payload),
        catch: () => new FeedbackInvalidError({ message: "Polaris couldn't prepare it" }),
      });

      const accepted: FeedbackAccepted = yield* sender.send({ ...payload, pow });

      return { id: accepted.id, replyTo: account?.label ?? null };
    });

  return { sender, submit };
};
