import { forEveryCombination } from "@polaris/view-state/testing";
import { expect, test } from "bun:test";
import { newDraft } from "../state.ts";
import { MessageDialog, messageDialogOf } from "./messageDialog.ts";

const DRAFT = newDraft("Message the lead about B1", "recommend_and_return", "About B1: ");

test("the dialog opens exactly on a draft its viewer may send, and drops one it may not (02-2)", () => {
  forEveryCombination({ draft: [null, DRAFT], allowed: [false, true] }, ({ draft, allowed }) => {
    const dialog = messageDialogOf(draft, allowed);

    expect(MessageDialog.$is("Open")(dialog) ? dialog.draft : null).toBe(allowed ? draft : null);
    expect(MessageDialog.$is("Dropped")(dialog)).toBe(draft !== null && !allowed);
  });
});
