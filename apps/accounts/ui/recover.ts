/**
 * Passkey recovery in the browser (ENG-1713; README, Recovery): start for a code, wait while a
 * Desktop App with user access on a bound Host approves it, then make the new passkey. DOM-free;
 * one recovery at a time, and a cancelled or superseded wait drops its late answers.
 */
import { createLatest } from "@polaris/view-state";
import { Match, Option, Schema } from "effect";
import { type Authenticator, Finished, RECOVERY_SPENT, recoverPasskey } from "./ceremony.ts";
import { refusalOf } from "./model.ts";
import { type Fetch, send } from "./request.ts";
import { Recovery, type Started } from "./flows.ts";
import { CreationOptionsJSON } from "./webauthn.ts";

export { Recovery, type Started } from "./flows.ts";

const decodeStarted = Schema.decodeUnknownOption(
  Schema.Struct({ code: Schema.String, expiresAt: Schema.String, options: CreationOptionsJSON })
);

const decodeStatus = Schema.decodeUnknownOption(Schema.Struct({ approved: Schema.Boolean }));

const jsonOf = (response: Response) => response.json().catch(() => null);

const UNANSWERED = "This server didn't answer. Try again.";

/** `POST /recovery-start`, as the state it leads to. */
const start = async (fetch: Fetch): Promise<Recovery> => {
  const response = await send(fetch, "POST", "/v1/account/passkeys/recovery-start");

  if (response.status === 401) return Recovery.SignedOut();

  if (response.ok)
    return Option.match(decodeStarted(await jsonOf(response)), {
      onNone: () => Recovery.Refused({ reason: UNANSWERED }),
      onSome: (started) => Recovery.Waiting({ started }),
    });

  return Match.value(Option.getOrNull(await refusalOf(response))).pipe(
    Match.when("RecoveryUnavailable", () => Recovery.Unavailable()),
    Match.when("RecoveryLimit", () => Recovery.Limited()),
    Match.orElse(() => Recovery.Refused({ reason: UNANSWERED }))
  );
};

const lapsed = (started: Started, now: Date) => now.getTime() >= Date.parse(started.expiresAt);

/** `POST /recovery-status`: approved, still waiting (or unanswered: asked again), or over. */
const status = async (fetch: Fetch, started: Started, now: () => Date): Promise<Recovery> => {
  const challenge = started.options.challenge;
  const response = await send(fetch, "POST", "/v1/account/passkeys/recovery-status", { challenge });

  if (response.status === 401) return Recovery.SignedOut();

  if (response.status === 400)
    return lapsed(started, now()) ? Recovery.Expired() : Recovery.Used({ reason: null });

  const approved = Option.getOrNull(decodeStatus(await jsonOf(response)))?.approved;

  return approved === true
    ? Recovery.Approved({ started, reason: null })
    : Recovery.Waiting({ started });
};

export interface RecoverShell {
  readonly fetch: Fetch;
  readonly authenticator: Authenticator;
  /** "Safari, macOS": what the new passkey is called. */
  readonly deviceName: string;
  readonly now: () => Date;
  readonly sleep: (ms: number) => Promise<void>;
  /** The state changed: repaint. */
  readonly changed: () => void;
}

/** How often a waiting recovery asks whether it was approved. */
export const RECOVERY_POLL_MS = 2_000;

const added = (finished: Finished, started: Started): Recovery =>
  Match.valueTags(finished, {
    Done: () => Recovery.Recovered(),
    SignedOut: () => Recovery.SignedOut(),
    NoPasskey: () => Recovery.Used({ reason: RECOVERY_SPENT }),
    Locked: () => Recovery.Used({ reason: RECOVERY_SPENT }),
    Failed: ({ reason }) =>
      reason === RECOVERY_SPENT
        ? Recovery.Used({ reason })
        : Recovery.Approved({ started, reason }),
  });

export const createRecovery = (shell: RecoverShell) => {
  let recovery: Recovery = Recovery.Offer();
  const waits = createLatest<"recovery">();

  const set = (next: Recovery) => {
    recovery = next;
    shell.changed();
  };

  /** Asks until approved or over; a cancel or a new start ends this loop's say. */
  const wait = async (started: Started) => {
    const ticket = waits.begin("recovery");

    while (waits.isCurrent(ticket) && Recovery.$is("Waiting")(recovery)) {
      await shell.sleep(RECOVERY_POLL_MS);

      if (!waits.isCurrent(ticket)) return;

      if (lapsed(started, shell.now())) return set(Recovery.Expired());

      const next = await status(shell.fetch, started, shell.now).catch(() =>
        Recovery.Waiting({ started })
      );

      if (waits.isCurrent(ticket) && Recovery.$is("Waiting")(recovery)) set(next);
    }
  };

  const begin = async () => {
    if (Recovery.$is("Starting")(recovery) || Recovery.$is("Adding")(recovery)) return;
    waits.cancel("recovery");
    set(Recovery.Starting());
    const next = await start(shell.fetch).catch(() => Recovery.Refused({ reason: UNANSWERED }));

    set(next);

    if (Recovery.$is("Waiting")(next)) await wait(next.started);
  };

  const add = async () => {
    if (!Recovery.$is("Approved")(recovery)) return;
    const { started } = recovery;

    set(Recovery.Adding({ started }));

    const finished = await recoverPasskey(
      shell.fetch,
      shell.authenticator,
      shell.deviceName,
      started.options
    );

    set(added(finished, started));
  };

  /** Back to the offer; the code lapses on its own at the server. */
  const cancel = () => {
    if (Recovery.$is("Adding")(recovery)) return;
    waits.cancel("recovery");
    set(Recovery.Offer());
  };

  return { view: () => recovery, begin, add, cancel };
};

export type RecoveryFlow = ReturnType<typeof createRecovery>;
