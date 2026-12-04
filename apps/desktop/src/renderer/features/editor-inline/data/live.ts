/**
 * The real proposer: `inline.propose` on the file's Host, through the main process's feed; never
 * for a Model the account can't run (`harness/sendGate.ts`).
 */
import { Match } from "effect";
import { polaris } from "../../bridge.ts";
import { whenGranted } from "../../harness/sendGate.ts";
import type { Proposer } from "./proposer.ts";

const propose: Proposer = (hostKey, request, handlers) => {
  let proposed = false;

  return polaris().subscribe(
    "inline.propose",
    { hostKey, ...request },
    {
      items: (items) => {
        for (const item of items) {
          Match.value(item).pipe(
            Match.tagsExhaustive({
              Delta: ({ text }) => handlers.onDelta(text),
              Proposed: ({ patch, thoughtMs }) => {
                proposed = true;
                handlers.onProposed(patch, thoughtMs);
              },
            })
          );
        }
      },
      end: (error) => {
        if (error !== null) handlers.onFailed(error.message);
        else if (!proposed) handlers.onFailed("The harness stopped without a proposal");
      },
    }
  );
};

export const liveProposer: Proposer = (hostKey, request, handlers) =>
  whenGranted(
    hostKey,
    request.harness,
    request.model,
    () => propose(hostKey, request, handlers),
    handlers.onFailed
  );
