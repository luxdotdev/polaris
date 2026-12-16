/**
 * The Review Checkout chip beside the primary action (Paper R5 8B5-0) and its menu (R4 804-0),
 * on one pull request's checkouts.
 */
import { Popover } from "@polaris/ui";
import type { OpenPull } from "../../../../../shared/api.ts";
import { useShellActions } from "../../../../shell/hooks.ts";
import type { ReviewSlotProps } from "../../surface.ts";
import { checkOutOn, runFix, startRunIn, stopRunIn, updateCheckout } from "../actions.ts";
import { chipAction } from "../model/chip.ts";
import { pullName } from "../model/watch.ts";
import { type CheckoutModel, useCheckout } from "../useCheckout.ts";
import { CheckoutMenu } from "./CheckoutMenu.tsx";
import { ChipFace } from "./ChipFace.tsx";
import { askKey, sendMenu, useChipMenu } from "./menu.ts";

const runAction = (
  model: CheckoutModel,
  pull: OpenPull,
  nav: ReturnType<typeof useShellActions>
) => {
  const { view, held, nextPlace, detail, command } = model;

  if (held !== null && view.kind === "new-commits") void updateCheckout(held);
  else if (held !== null && view.kind === "blocked") runFix(view.block.fix, held, pull, nav);
  else if (held !== null && view.kind === "ready" && command.kind === "found") {
    void startRunIn(held, command.command);
  } else if (held !== null && view.kind === "running") void stopRunIn(held);
  else if (view.kind === "offline" && nextPlace !== null && detail !== null) {
    void checkOutOn(nextPlace, pull, detail);
  }
};

/** Actions that only open the menu: a clone picks its Host there. */
const opensMenu = (model: CheckoutModel) =>
  model.view.kind === "none" || model.view.kind === "clone-failed";

/** A fix that throws work away asks first: what it asks about, or null. */
const askAbout = ({ view, held }: CheckoutModel) =>
  view.kind === "blocked" && view.block.confirm !== null && held !== null
    ? askKey(held.checkout.id, held.checkout.updatedAt, view.block.confirm)
    : null;

export const CheckoutChip = ({ subject }: ReviewSlotProps) =>
  subject.kind === "pull" ? <PullCheckoutChip pull={subject.pull} /> : null;

const PullCheckoutChip = ({ pull }: { readonly pull: OpenPull }) => {
  const model = useCheckout(pull);
  const nav = useShellActions();
  const name = pullName(pull);
  const menu = useChipMenu(name);
  const about = askAbout(model);
  const menuFirst = about !== null || opensMenu(model);

  const onAction = () => {
    if (about !== null) sendMenu(name, { type: "ask", about });
    else if (menuFirst) sendMenu(name, { type: "open" });
    else runAction(model, pull, nav);
  };

  return (
    <Popover
      open={menu.value !== "closed"}
      onOpenChange={(next) => sendMenu(name, next ? { type: "open" } : { type: "close" })}
    >
      <ChipFace
        view={model.view}
        action={chipAction(model.view)}
        actionOpensMenu={menuFirst}
        onAction={onAction}
      />
      <CheckoutMenu
        model={model}
        pull={pull}
        asking={menu.value === "asking" && menu.context.asked === about}
        onAsk={() => about !== null && sendMenu(name, { type: "ask", about })}
        onKeep={() => sendMenu(name, { type: "keep" })}
        onDone={() => sendMenu(name, { type: "close" })}
      />
    </Popover>
  );
};
