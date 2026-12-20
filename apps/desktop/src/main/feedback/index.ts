/**
 * The Desktop App's Feedback sender (ADR 0150, ENG-1674): builds the `FeedbackRequest`, signs it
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
  decodeFeedbackChallenge,
  diagnosticsStatementBinding,
  feedbackStatementBinding,
  FeedbackText,
  FeedbackUnavailableError,
  decodeFeedbackRequest,
  FEEDBACK_MAX_DIAGNOSTICS_BYTES,
  solveDiagnosticsBundleProofOfWork,
  solveFeedbackProofOfWork,
} from "@polaris/feedback";
import { Effect, Option, Predicate, Schema } from "effect";
import {
  DIAGNOSTICS_TOO_LARGE,
  FEEDBACK_ACCOUNT_CHANGED,
  type FeedbackAccountView,
  type FeedbackDraft,
  type FeedbackSent,
} from "../../shared/feedbackContract.ts";

/** The signed-in Account: its id, what the dialog calls it, and a statement for one binding. */
export interface FeedbackAccount extends FeedbackAccountView {
  /** A fresh Account statement committing to `binding` (V-450: one per POST). */
  readonly statement: (binding: string) => Promise<string>;
}

/** The dialog showed one Account and another (or none) is signed in now; nothing was sent. */
export class FeedbackAccountChangedError extends Schema.TaggedError<FeedbackAccountChangedError>()(
  FEEDBACK_ACCOUNT_CHANGED,
  { message: Schema.String }
) {}

const decodeText = Schema.decodeUnknownEffect(FeedbackText);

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
  readonly solve?: (payload: FeedbackPowPayload, challenge: string) => Promise<FeedbackProofOfWork>;
  readonly solveBundle?: (
    ref: DiagnosticsBundleRef,
    challenge: string,
    statement: string | null
  ) => Promise<FeedbackProofOfWork>;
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

/** A development build may post to a local site (`POLARIS_DESKTOP_FEEDBACK_ORIGIN`); releases never. */
export const feedbackOrigin = (development: boolean, env: NodeJS.ProcessEnv): string =>
  (development ? env.POLARIS_DESKTOP_FEEDBACK_ORIGIN : undefined) ?? FEEDBACK_ORIGIN;

const encodeBundle = (bundle: DiagnosticsBundle) =>
  new TextEncoder().encode(JSON.stringify(bundle));

/** Whether the bundle is under the 2 MB the server accepts. */
export const bundleFits = (bundle: DiagnosticsBundle) =>
  encodeBundle(bundle).byteLength <= FEEDBACK_MAX_DIAGNOSTICS_BYTES;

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

/** What one send carries in its headers: the challenge, and the statement when signed. */
const sendHeaders = (
  challenge: string,
  statement: string | null,
  extra: Record<string, string> = {}
) => {
  const headers = new Headers({ ...extra, "feedback-challenge": challenge });

  if (statement !== null) headers.set("feedback-statement", statement);

  return headers;
};

const failedBy = (response: Response) => Effect.promise(() => errorOf(response)).pipe(Effect.flip);

export const createFeedbackSender = (deps: FeedbackSenderDeps) => {
  const origin = deps.origin ?? FEEDBACK_ORIGIN;
  const base = `${origin}${FEEDBACK_INGEST_PATH}${deps.development ? "/dry-run" : ""}`;
  const now = deps.now ?? (() => new Date());

  const solve =
    deps.solve ?? ((payload, challenge) => solveFeedbackProofOfWork(payload, challenge));

  const solveBundle =
    deps.solveBundle ??
    ((ref, challenge, statement) => solveDiagnosticsBundleProofOfWork(ref, challenge, statement));

  /** One challenge per send (V-450); both POSTs echo it. */
  const challengeOf = Effect.gen(function* () {
    const response = yield* Effect.tryPromise({
      try: () => deps.fetch(base, { method: "GET" }),
      catch: unreachable,
    });

    if (!response.ok) return yield* failedBy(response);
    const body = yield* Effect.tryPromise({ try: () => response.json(), catch: unreachable });

    return yield* Effect.try({
      try: () => decodeFeedbackChallenge(body).challenge,
      catch: () => new FeedbackUnavailableError({ message: `${HOST} sent an unexpected answer` }),
    });
  });

  /** A statement for exactly this binding, or null when anonymous. */
  const statementFor = (account: FeedbackAccount | null, binding: () => string) =>
    account === null
      ? Effect.succeed(null)
      : Effect.tryPromise({
          try: () => account.statement(binding()),
          catch: () => new FeedbackUnavailableError({ message: "Polaris couldn't sign you in" }),
        });

  /** The uploaded bundle's ref, or why it wasn't attached; a failed upload never fails the send. */
  const uploadDiagnostics = (account: FeedbackAccount | null, challenge: string) =>
    Effect.gen(function* () {
      const bundle = deps.diagnostics();
      // The server keeps only bodies that equal `JSON.stringify` of what it parses.
      const bytes = encodeBundle(bundle);

      if (bytes.byteLength > FEEDBACK_MAX_DIAGNOSTICS_BYTES) return DIAGNOSTICS_TOO_LARGE;
      const ref = bundleRef(bytes, bundle);

      const statement = yield* statementFor(account, () =>
        diagnosticsStatementBinding(ref, challenge)
      );

      const pow = yield* Effect.tryPromise({
        try: () => solveBundle(ref, challenge, statement),
        catch: () => new FeedbackInvalidError({ message: "Polaris couldn't prepare diagnostics" }),
      });

      const headers = sendHeaders(challenge, statement, { "feedback-proof": JSON.stringify(pow) });
      const url = `${base}/diagnostics/${ref.bundleId}`;
      const response = yield* post(deps.fetch, url, bytes, headers);

      if (!response.ok) return yield* failedBy(response);

      return ref;
    }).pipe(Effect.catch((error) => Effect.succeed(error.message)));

  /** Posts one built request with the send's challenge and the statement it carries. */
  const sendRequest = (request: FeedbackRequest, challenge: string) =>
    Effect.gen(function* () {
      const valid = yield* Effect.try({
        try: () => decodeFeedbackRequest(request),
        catch: () => new FeedbackInvalidError({ message: "Write something to send" }),
      });

      const statement = valid.sender.kind === "account" ? valid.sender.statement : null;
      const headers = sendHeaders(challenge, statement);
      const response = yield* post(deps.fetch, base, JSON.stringify(valid), headers);

      if (!response.ok) return yield* failedBy(response);
      const accepted = decodeAccepted(yield* Effect.promise(() => response.json()));

      if (Option.isSome(accepted)) return accepted.value;

      return yield* new FeedbackInvalidError({ message: `${HOST} sent an unexpected answer` });
    });

  /** The Account the draft names, if it is still the one signed in; anonymous reads none. */
  const accountFor = (draft: FeedbackDraft) =>
    Effect.gen(function* () {
      if (draft.sender.kind === "anonymous") return null;
      const account = deps.account();

      if (account?.id === draft.sender.accountId) return account;

      return yield* new FeedbackAccountChangedError({
        message: "the signed-in Account changed; check who it's sent as and send again",
      });
    });

  /** Builds, signs and sends one draft; the payload is exactly what "What's sent" describes. */
  const submit = (
    draft: FeedbackDraft
  ): Effect.Effect<FeedbackSent, FeedbackError | FeedbackAccountChangedError> =>
    Effect.gen(function* () {
      const text = yield* decodeText(draft.text).pipe(
        Effect.mapError(() => new FeedbackInvalidError({ message: "Write something to send" }))
      );

      const account = yield* accountFor(draft);
      const challenge = yield* challengeOf;
      const upload = draft.includeDiagnostics ? yield* uploadDiagnostics(account, challenge) : null;
      const diagnostics = Predicate.isString(upload) ? null : upload;

      const plain: Omit<FeedbackPowPayload, "sender"> = {
        schemaVersion: FEEDBACK_SCHEMA_VERSION,
        text,
        context: { ...deps.context(), view: draft.view },
        submittedAt: now().toISOString(),
      };

      const { crashSignature } = draft;
      const crashed = crashSignature === undefined ? plain : { ...plain, crashSignature };
      const unsigned = diagnostics === null ? crashed : { ...crashed, diagnostics };

      const statement = yield* statementFor(account, () =>
        feedbackStatementBinding(unsigned, challenge)
      );

      const payload: FeedbackPowPayload = {
        ...unsigned,
        sender: statement === null ? { kind: "anonymous" } : { kind: "account", statement },
      };

      const pow = yield* Effect.tryPromise({
        try: () => solve(payload, challenge),
        catch: () => new FeedbackInvalidError({ message: "Polaris couldn't prepare it" }),
      });

      const accepted: FeedbackAccepted = yield* sendRequest({ ...payload, pow }, challenge);

      return {
        id: accepted.id,
        replyTo: account?.label ?? null,
        diagnosticsMissing: Predicate.isString(upload) ? upload : null,
      };
    });

  return { submit };
};
