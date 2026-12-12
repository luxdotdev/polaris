/**
 * Desktop Vulnerabilities calls (ENG-1086): only on a Host whose Daemon has the `vulnerabilities`
 * capability. This app's connection is the user's, so a dismiss sent here is the user's own.
 */
import type { LiveSession } from "@polaris/client";
import {
  BOOK_REFUSALS,
  type Capability,
  Unsupported,
  VULNERABILITIES_CAPABILITY,
  VULNERABILITY_BOOKS_CAPABILITY,
  VulnerabilityRefused,
} from "@polaris/protocol";
import { Effect, Schema, Stream } from "effect";
import type { IpcError } from "../../shared/api.ts";
import type { RequestInput, SubscriptionInput } from "../../shared/contract.ts";
import { HostDirectory, toIpcError } from "../hosts.ts";

type Tagged = { readonly _tag: string; readonly message: string };

/**
 * The Daemon writes these refusals for agents (tool and RPC names, Worktree ids); the user reads
 * what happened and what to do instead.
 */
const USER_REFUSALS = new Map([
  [
    BOOK_REFUSALS.unknownCheckout,
    {
      message: "That checkout is no longer in this workspace",
      fix: "Pick another checkout, or show all checkouts.",
    },
  ],
  [
    BOOK_REFUSALS.otherCheckout,
    { message: "That record lives in another checkout", fix: "Show all checkouts and try again." },
  ],
  [
    "E-CURSOR",
    {
      message: "Polaris lost its place reading this workspace",
      fix: "Retry to read it again from the start.",
    },
  ],
  [
    "E-WRITE-UNAVAILABLE",
    {
      message: "The change couldn’t be applied, and nothing was recorded",
      fix: "Wait for the sweep under way to finish, then try again.",
    },
  ],
]);

/** A refusal keeps its code; one written for agents reads as user copy. An older Daemon names the upgrade. */
export const toVulnerabilitiesIpcError = (error: Tagged): IpcError => {
  if (Schema.is(VulnerabilityRefused)(error)) {
    const copy = USER_REFUSALS.get(error.code);

    return copy === undefined
      ? { code: error.code, message: error.message, fix: error.fix }
      : { code: error.code, ...copy };
  }

  if (Schema.is(Unsupported)(error))
    return {
      code: "Unsupported",
      message: "Vulnerabilities need a newer daemon on this host",
    };

  return toIpcError(error);
};

const unsupported = (capability: Capability) => new Unsupported({ capability });

/** The Host's live session, refused as Unsupported when its Daemon predates Vulnerabilities. */
const live = (hostKey: string, capability: Capability = VULNERABILITIES_CAPABILITY) =>
  HostDirectory.use((dir) => dir.connection(hostKey)).pipe(
    Effect.flatMap((connection) => connection.session),
    Effect.flatMap((session): Effect.Effect<LiveSession, Unsupported> =>
      session.capabilities.includes(capability)
        ? Effect.succeed(session)
        : Effect.fail(unsupported(capability))
    )
  );

/** A selector (`checkout`) or a home book (`book`) needs a Daemon with books (ADR 0146). */
export const capabilityFor = (input: { readonly checkout?: unknown; readonly book?: unknown }) =>
  input.checkout === undefined && input.book === undefined
    ? VULNERABILITIES_CAPABILITY
    : VULNERABILITY_BOOKS_CAPABILITY;

const onHost = <A, E extends Tagged>(
  hostKey: string,
  capability: Capability,
  call: (session: LiveSession) => Effect.Effect<A, E>
) =>
  live(hostKey, capability).pipe(Effect.flatMap(call), Effect.mapError(toVulnerabilitiesIpcError));

export const vulnerabilitiesHandlers = {
  "vulnerabilities.dismiss": ({ hostKey, ...input }: RequestInput<"vulnerabilities.dismiss">) =>
    onHost(hostKey, capabilityFor(input), (session) =>
      session.client["vulnerabilities.dismiss"](input)
    ),
  "vulnerabilities.reopen": ({ hostKey, ...input }: RequestInput<"vulnerabilities.reopen">) =>
    onHost(hostKey, capabilityFor(input), (session) =>
      session.client["vulnerabilities.reopen"](input)
    ),
  // Books (ADR 0146) need their own capability: an older Daemon answers Unsupported.
  "vulnerabilities.books": ({ hostKey, ...input }: RequestInput<"vulnerabilities.books">) =>
    live(hostKey, VULNERABILITY_BOOKS_CAPABILITY).pipe(
      Effect.flatMap((session) => session.client["vulnerabilities.books"](input)),
      Effect.mapError(toVulnerabilitiesIpcError)
    ),
};

/** The feed ends with its connection; the renderer opens it again on the next epoch. */
export const vulnerabilitiesOpeners = {
  "vulnerabilities.watch": ({ hostKey, ...input }: SubscriptionInput<"vulnerabilities.watch">) =>
    Stream.unwrap(
      Effect.map(live(hostKey, capabilityFor(input)), (session) =>
        session.client["vulnerabilities.watch"](input)
      )
    ).pipe(Stream.mapError(toVulnerabilitiesIpcError)),
};
