/**
 * What the chip and its menu do: update, remove, check out on another Host, open a terminal
 * in the checkout, and each blocker's fix. Commands go to the Host holding the checkout.
 */
import type { ReviewCheckout } from "@polaris/protocol";
import { createMachineStore } from "@polaris/view-state";
import { Match } from "effect";
import type { OpenPull } from "../../../../shared/api.ts";
import type { PullDetailView } from "../../../../shared/github.ts";
import { Commands } from "../../../commands.ts";
import type { ShellActions } from "../../../routes/navigation.ts";
import { send } from "../../session/dispatch.ts";
import { isTerminalShown, runInTerminal, toggleTerminal } from "../../terminal/index.ts";
import { openCheckout } from "../data/autoCheckout.ts";
import type { CheckoutFix } from "./model/chip.ts";
import { type After, followUpMachine, isFollowUpEffect } from "./model/followUp.ts";
import type { Place } from "./model/hosts.ts";
import { pullName, pullOf, watchKey } from "./model/watch.ts";
import { runningCommand, startRun, stopRun } from "./run.ts";
import { forgetRemoved, rememberHost, rememberRemoved, repoName } from "./store.ts";

export interface Held {
  readonly hostKey: string;
  readonly hostLabel: string;
  readonly checkout: ReviewCheckout;
}

type Nav = Pick<ShellActions, "selectWorkspace" | "selectSession">;

const sendUpdate = (held: Held, discardChanges: boolean) =>
  send(
    held.hostKey,
    Commands.UpdateReviewCheckout({ checkoutId: held.checkout.id, discardChanges }),
    "Couldn’t update the review checkout"
  );

/** What follows each checkout's update (08-7), keyed by `watchKey`, outside any component. */
const followUps = createMachineStore(followUpMachine);

const perform = (held: Held, emitted: ReadonlyArray<unknown>) => {
  const pull = pullOf(held.checkout);

  for (const effect of emitted.filter(isFollowUpEffect)) {
    if (effect.type === "restart") void startRun(held, effect.command);
    else if (pull !== null) void removeCheckout(held, { ...pull, pullId: null }, "user");
  }
};

const seenOf = ({ state, head, blocked, updatedAt }: ReviewCheckout) => ({
  state,
  head,
  during: blocked?.during ?? null,
  updatedAt,
});

/** The Host folded the checkout again: an update this window sent may have settled. */
export const observeCheckout = (held: Held) => {
  const key = watchKey(held.hostKey, held.checkout);

  perform(held, followUps.step(key, { type: "seen", ...seenOf(held.checkout) }).emitted);
};

/** Each update's token, so an older update's reply never settles a newer one's follow-up. */
let updates = 0;

/** Sends the update; what follows it (`after`) waits for the Host's own fold of it. */
const updateThen = async (held: Held, discardChanges: boolean, after: After | null) => {
  const key = watchKey(held.hostKey, held.checkout);
  const token = ++updates;

  if (after !== null) {
    followUps.send(key, { type: "begin", after, since: seenOf(held.checkout), token });
  }

  const ok = await sendUpdate(held, discardChanges);

  if (after !== null) perform(held, followUps.step(key, { type: "sent", ok, token }).emitted);

  return ok;
};

/** A running command is stopped first and started again once the checkout is at the new head. */
export const updateCheckout = async (held: Held, discardChanges = false) => {
  const running = runningCommand(held);

  if (running !== null) await stopRun(held);

  return updateThen(
    held,
    discardChanges,
    running === null ? null : { kind: "restart", command: running }
  );
};

/** Test teardown: every pending follow-up is dropped. */
export const clearCheckoutFlows = () => followUps.clear();

export const startRunIn = (held: Held, command: string) => startRun(held, command);

export const stopRunIn = (held: Held) => stopRun(held);

export const removeCheckout = async (
  held: Held,
  pull: OpenPull,
  reason: "merged" | "closed" | "user"
) => {
  // A run inside would keep the checkout in use.
  await stopRun(held);

  const sent = await send(
    held.hostKey,
    Commands.RemoveReviewCheckout({ checkoutId: held.checkout.id, reason }),
    "Couldn’t remove the review checkout"
  );

  if (sent) rememberRemoved(pullName(pull), { host: held.hostLabel, reason });

  return sent;
};

/** Drops the checkout's edits (an update with `discardChanges`), then removes it once it settles. */
export const discardAndRemove = async (held: Held) => {
  // Removing stops a run anyway; it isn't started again.
  if (runningCommand(held) !== null) await stopRun(held);

  return updateThen(held, true, { kind: "remove" });
};

/** Checks the pull request out on `place`, which becomes the repository's last used Host. */
export const checkOutOn = (place: Place, pull: OpenPull, detail: PullDetailView) => {
  rememberHost(repoName(pull.repo), place.hostKey);
  forgetRemoved(pullName(pull));

  return openCheckout(place, pull, detail);
};

/** Shows the checkout's Host and Workspace in Orchestrate with a shell in the checkout. */
export const openTerminalIn = (nav: Nav, held: Held, pull: OpenPull) => {
  const { hostKey, checkout } = held;
  const workspaceId = checkout.workspaceId;

  nav.selectWorkspace({ hostKey, workspaceId });
  void runInTerminal(
    { hostKey, workspaceId },
    {
      key: `review:${checkout.id}`,
      title: `#${pull.number} checkout`,
      cwd: checkout.path,
      argv: null,
    }
  );
};

const showTerminal = (nav: Nav, held: Held) => {
  const { hostKey, checkout } = held;

  nav.selectWorkspace({ hostKey, workspaceId: checkout.workspaceId });

  if (!isTerminalShown(hostKey, checkout.workspaceId)) {
    toggleTerminal({ hostKey, workspaceId: checkout.workspaceId }, checkout.path, "checkout");
  }
};

/** Runs a blocker's one fix. */
export const runFix = (fix: CheckoutFix, held: Held, pull: OpenPull, nav: Nav) =>
  Match.value(fix).pipe(
    Match.discriminatorsExhaustive("kind")({
      retry: () => void updateCheckout(held),
      "fetch-full": () => void updateCheckout(held),
      "discard-update": () => void updateCheckout(held, true),
      "discard-remove": () => void discardAndRemove(held),
      "open-terminal": () => openTerminalIn(nav, held, pull),
      "show-terminal": () => showTerminal(nav, held),
      "show-session": ({ sessionId }) => nav.selectSession({ hostKey: held.hostKey, sessionId }),
    })
  );
