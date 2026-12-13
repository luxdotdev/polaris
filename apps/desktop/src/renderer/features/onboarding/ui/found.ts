/**
 * What the Welcome says it found on this machine (catalog 07-7, ADR 0145): looking, found, or
 * couldn't look, from the local Host's Harness check and the `~/.ssh/config` read.
 */
import { RefusableView } from "@polaris/view-state";
import { Data, Match, Option } from "effect";
import { type Availability, installedHarnesses } from "../model.ts";

export type Found = Data.TaggedEnum<{
  /** The local Daemon isn't connected yet, the ask is out, or an empty answer waits on the hosts. */
  Looking: Record<never, never>;
  Found: { readonly availability: Availability; readonly sshHosts: number | null };
  /** The check failed, or this Daemon can't report its Harnesses. */
  CouldNotLook: { readonly sshHosts: number | null };
}>;

export const Found = Data.taggedEnum<Found>();

/**
 * The local Host's Harness check: its ask's view, no way to ask on a connected Daemon, or no
 * local Host at all once the Hosts are listed (a Windows PC).
 */
export type HarnessCheck = RefusableView<Availability, string> | "unsupported" | "no-host";

export interface FoundInput {
  readonly check: HarnessCheck;
  /** `~/.ssh/config`'s Hosts; null until read. */
  readonly sshHosts: number | null;
}

const found = (availability: Availability, sshHosts: number | null): Found =>
  // "No agents yet" waits for the hosts too, so it never turns into a hosts line a moment later.
  installedHarnesses(availability).length === 0 && sshHosts === null
    ? Found.Looking()
    : Found.Found({ availability, sshHosts });

const fromLast = (last: Option.Option<Availability>, sshHosts: number | null): Found =>
  Option.match(last, { onNone: () => Found.Looking(), onSome: (a) => found(a, sshHosts) });

export const foundOf = ({ check, sshHosts }: FoundInput): Found =>
  check === "unsupported" || check === "no-host"
    ? Found.CouldNotLook({ sshHosts })
    : RefusableView.$match(check, {
        Loading: () => Found.Looking(),
        Ready: ({ value }) => found(value, sshHosts),
        // An ask always answers with a report, so an end with none is a check that came back empty-handed.
        Empty: () => Found.CouldNotLook({ sshHosts }),
        Failed: () => Found.CouldNotLook({ sshHosts }),
        Refused: () => Found.CouldNotLook({ sshHosts }),
        // The local Daemon starting up is not a failure; one that needs the user is.
        Away: ({ connection, last }) =>
          Match.value(connection).pipe(
            Match.when("needs-attention", () => Found.CouldNotLook({ sshHosts })),
            Match.orElse(() => fromLast(last, sshHosts))
          ),
      });
