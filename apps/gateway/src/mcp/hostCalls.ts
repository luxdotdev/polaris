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
import { Effect, Match, Option, Redacted, type Schema } from "effect";
import type { HostLinkRow } from "../db/schema.ts";
import type { KeyVault } from "../keys/vault.ts";
import { LinkError, type HostLink, type LinkTarget } from "../links/link.ts";
import type { LinkPool } from "../links/pool.ts";
import { openLink } from "../registry/keys.ts";
import type { RpcClientError } from "effect/rpc/RpcClientError";
import { finding } from "./result.ts";

/** How long a Host has to answer an RPC, before `wait` (README: Timeouts). */
export const RPC_TIMEOUT_MS = 10_000;

export type HostOutcome<A> =
  | { readonly ok: true; readonly value: A }
  | { readonly ok: false; readonly finding: RemoteFinding };

const offline = (name: string) =>
  finding(
    "E-HOST-OFFLINE",
    `${name} is offline, or remote agents were turned off there`,
    "Nothing was sent and nothing is queued. Tell the user to wake it or open Polaris there, then call again."
  );

const timedOut = (name: string, seconds: number) =>
  finding(
    "E-HOST-TIMEOUT",
    `${name} did not answer in ${seconds} s`,
    "For delegate or a reply, call session to see whether it took effect before retrying with the same requestId."
  );

const relayDown = () =>
  finding("E-GATEWAY", "Polaris could not reach its relay", "Call again in a minute.");

/** Admission failing on the Host (README: The RPC group). */
const refusedFinding = (name: string, error: RemoteAgentRefused): RemoteFinding =>
  Match.value(error.reason).pipe(
    Match.when("route-off", () => offline(name)),
    Match.whenOr("person", "issuer", "audience", (reason) =>
      finding(
        "E-NOT-ADMITTED",
        `${name} does not accept this account for remote agents (${reason})`,
        "The user turns remote agents on for that host from this account, in the Polaris Desktop App."
      )
    ),
    Match.orElse((reason) =>
      finding(
        "E-TOKEN",
        `${name} could not check your sign-in (${reason})`,
        "Sign in to Polaris again in this agent's connector settings, then retry."
      )
    )
  );

const linkFinding = (name: string, error: LinkError): RemoteFinding =>
  Match.value(error.reason).pipe(
    Match.when("offline", () => offline(name)),
    Match.when("timeout", () => timedOut(name, 5)),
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
    rpc: (link: HostLink) => Effect.Effect<A, RemoteAgentRefused | RpcClientError>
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
                Effect.succeed<HostOutcome<A>>({
                  ok: false,
                  finding: refusedFinding(row.name, error),
                })
              ),
              // The link dropped mid-call: the Host went away or turned the route off.
              Effect.catch(() =>
                Effect.succeed<HostOutcome<A>>({ ok: false, finding: offline(row.name) })
              ),
              Effect.timeoutOrElse({
                duration: budget,
                orElse: () =>
                  Effect.succeed<HostOutcome<A>>({
                    ok: false,
                    finding: timedOut(row.name, Math.round(budget / 1000)),
                  }),
              })
            )
          );
        }
      );
    } catch (error) {
      if (error instanceof LinkError) return { ok: false, finding: linkFinding(row.name, error) };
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
    run<RemoteToolResult>(row, deadline, (link) =>
      link.rpc.client["remoteAgent.call"]({
        token: Redacted.make(token),
        tool,
        input,
      })
    );

  return { summary, call };
};

export type HostCalls = ReturnType<typeof hostCalls>;
