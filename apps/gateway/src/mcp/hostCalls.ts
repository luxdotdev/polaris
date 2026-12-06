/**
 * Calls one Host over its link (README: Gateway → Host) and turns every way it can fail into
 * a finding: the link's own failures, admission refused on the Host, and timeouts.
 */
import type {
  RemoteAgentRefused,
  RemoteFinding,
  RemoteHostSummary,
  RemoteToolResult,
} from "@polaris/protocol";
import type { RelayAddress } from "@polaris/protocol/relay";
import { fromBase64Url } from "@polaris/protocol/relay";
import { Effect, Match, Option, Redacted, Schema } from "effect";
import type { HostLinkRow } from "../db/schema.ts";
import type { KeyVault } from "../keys/vault.ts";
import { LinkError, type HostLink, type LinkTarget } from "../links/link.ts";
import type { LinkPool } from "../links/pool.ts";
import { openLink } from "../registry/keys.ts";
import type { RpcClientError } from "effect/rpc/RpcClientError";
import { finding, type Fixable } from "./result.ts";

/** How long a Host has to answer an RPC, before `wait` (README: Timeouts). */
export const RPC_TIMEOUT_MS = 10_000;

export type HostOutcome<A> =
  | { readonly ok: true; readonly value: A }
  | ({ readonly ok: false } & Fixable);

const user = (one: RemoteFinding): Fixable => ({ finding: one, by: "user" });

const agent = (one: RemoteFinding): Fixable => ({ finding: one, by: "agent" });

const offline = (name: string) =>
  user(
    finding(
      "E-HOST-OFFLINE",
      `${name} is offline, or remote agents were turned off there`,
      "Nothing was sent and nothing is queued. Tell the user to wake it or open Polaris there, then call again."
    )
  );

const decodeMoreWork = Schema.decodeUnknownOption(Schema.Struct({ session: Schema.String }));

/** What to call after a timeout: the call may have acted, so check before a retry. */
export const timeoutFix = (tool: string, input: Schema.Json): string => {
  if (tool !== "delegate") return "Call again.";

  return Option.match(decodeMoreWork(input), {
    onSome: ({ session }) =>
      `Call session {session: "${session}"} to see whether the new turn arrived; if not, retry with the same requestId.`,
    onNone: () =>
      "Call hosts: a session it started is listed under Your sessions. If none is, retry with the same requestId.",
  });
};

const timedOut = (name: string, seconds: number, fix: string) =>
  agent(finding("E-HOST-TIMEOUT", `${name} did not answer in ${seconds} s`, fix));

const relayDown = () =>
  agent(finding("E-GATEWAY", "Polaris could not reach its relay", "Call again in a minute."));

/** Admission failing on the Host (README: The RPC group). */
const refusedFinding = (name: string, error: RemoteAgentRefused): Fixable =>
  Match.value(error.reason).pipe(
    Match.when("route-off", () => offline(name)),
    Match.whenOr("person", "issuer", "audience", (reason) =>
      user(
        finding(
          "E-NOT-ADMITTED",
          `${name} does not accept this account for remote agents (${reason})`,
          "The user turns remote agents on for that host from this account, in the Polaris Desktop App."
        )
      )
    ),
    Match.orElse((reason) =>
      user(
        finding(
          "E-TOKEN",
          `${name} could not check your sign-in (${reason})`,
          "The user signs in to Polaris again in this agent's connector settings."
        )
      )
    )
  );

/** The link never opened, so nothing was sent. */
const linkFinding = (name: string, error: LinkError): Fixable =>
  Match.value(error.reason).pipe(
    Match.when("offline", () => offline(name)),
    Match.when("timeout", () => timedOut(name, 5, "Nothing was sent. Call again.")),
    Match.when("relay", () => relayDown()),
    Match.exhaustive
  );

export interface HostCallsOptions {
  readonly vault: KeyVault;
  readonly pool: LinkPool;
  readonly issuer: string;
  /** The relay a Host that names none is dialled on. */
  readonly defaultRelay: string;
}

const keyBytes = (key: string) => Option.getOrThrow(fromBase64Url(key));

export const hostCalls = (options: HostCallsOptions) => {
  const target = async (row: HostLinkRow): Promise<LinkTarget> => ({
    relayUrl: row.relayUrl ?? options.defaultRelay,
    keys: await openLink(
      options.vault,
      { issuer: options.issuer, personId: row.personId, hostId: row.hostId },
      row.linkSecret
    ),
    // SAFETY: the registry stores only addresses that passed RelayParty's check.
    hostAddress: row.hostRelayAddress as RelayAddress,
    hostNoiseKey: keyBytes(row.hostNoiseKey),
  });

  /** Runs `rpc` on the Host's link within `deadline` (epoch ms); any failure is a finding. */
  const run = async <A>(
    row: HostLinkRow,
    deadline: number,
    rpc: (link: HostLink) => Effect.Effect<A, RemoteAgentRefused | RpcClientError>,
    afterTimeout = "Call again."
  ): Promise<HostOutcome<A>> => {
    const owner = { personId: row.personId, hostId: row.hostId, linkAddress: row.linkRelayAddress };

    try {
      return await options.pool.use(
        owner,
        () => target(row),
        deadline,
        (link) => {
          const budget = Math.max(0, deadline - Date.now());

          return Effect.runPromise(
            rpc(link).pipe(
              Effect.map((value): HostOutcome<A> => ({ ok: true, value })),
              Effect.catchTag("RemoteAgentRefused", (error) =>
                Effect.succeed<HostOutcome<A>>({ ok: false, ...refusedFinding(row.name, error) })
              ),
              // The link dropped mid-call: the Host went away or turned the route off.
              Effect.catch(() =>
                Effect.succeed<HostOutcome<A>>({ ok: false, ...offline(row.name) })
              ),
              Effect.timeoutOrElse({
                duration: budget,
                orElse: () =>
                  Effect.succeed<HostOutcome<A>>({
                    ok: false,
                    ...timedOut(row.name, Math.round(budget / 1000), afterTimeout),
                  }),
              })
            )
          );
        }
      );
    } catch (error) {
      if (error instanceof LinkError) return { ok: false, ...linkFinding(row.name, error) };
      throw error;
    }
  };

  /** `remoteAgent.summary`, for `hosts`. */
  const summary = (token: string, row: HostLinkRow, deadline: number) =>
    run<RemoteHostSummary>(row, deadline, (link) =>
      link.rpc.client["remoteAgent.summary"]({ token: Redacted.make(token) })
    );

  /** `remoteAgent.call`: one of the Host's tools, as the token's Remote Agent. */
  const call = (
    token: string,
    row: HostLinkRow,
    tool: string,
    input: Schema.Json,
    deadline: number
  ) =>
    run<RemoteToolResult>(
      row,
      deadline,
      (link) =>
        link.rpc.client["remoteAgent.call"]({
          token: Redacted.make(token),
          tool,
          input,
        }),
      timeoutFix(tool, input)
    );

  return { summary, call };
};

export type HostCalls = ReturnType<typeof hostCalls>;
