import { ACTION_STATES } from "@polaris/view-state";
import { forEveryCombination } from "@polaris/view-state/testing";
import { expect, test } from "bun:test";
import type { PolarisAccountView } from "../../../../shared/accountsContract.ts";
import { formOf, sheetOf, SheetView } from "./sheetView.ts";

test("14-7: Share sends exactly with a signed-in account shown, a handle, and no invite out", () => {
  forEveryCombination(
    { account: ["shown", "gone"] as const, handle: [true, false], invite: ACTION_STATES },
    (input) => {
      const form = formOf(input);

      expect(form.canSend).toBe(
        input.account === "shown" && input.handle && input.invite !== "pending"
      );
      // The field is held exactly while an invite is out, so the person shown is the one invited.
      expect(form.locked).toBe(input.invite === "pending");
      expect(form.locked && form.canSend).toBe(false);
      // Why Share was refused shows exactly once the invite failed, and goes with a new try.
      expect(form.refused).toBe(input.invite === "failed");
    }
  );
});

const account = (id: string, signedOutAt: number | null): PolarisAccountView => ({
  id,
  server: "https://accounts.example",
  serverLabel: "Polaris Cloud",
  isPolarisCloud: true,
  login: id,
  name: null,
  avatar: null,
  commitEmail: `${id}@example.com`,
  commitEmails: [],
  signedInAt: 0,
  signedOutAt,
});

test("14-7: sign-in shows exactly when the feed answered with no signed-in account", () => {
  forEveryCombination(
    { answered: [true, false], signedIn: [0, 1, 2], signedOut: [0, 1] },
    ({ answered, signedIn, signedOut }) => {
      const accounts = [
        ...Array.from({ length: signedIn }, (_, i) => account(`in${i}`, null)),
        ...Array.from({ length: signedOut }, (_, i) => account(`out${i}`, 1)),
      ];

      const view = answered
        ? sheetOf({ storageAvailable: true, accounts, workspaces: {}, signIn: null, failure: null })
        : sheetOf(null);

      expect(SheetView.$is("SignedOut")(view)).toBe(answered && signedIn === 0);
      expect(SheetView.$is("Loading")(view)).toBe(!answered);
      expect(SheetView.$is("Form")(view) ? view.accounts.length : 0).toBe(answered ? signedIn : 0);
      // The form names whoever signed out, so the sheet can say which account left.
      expect(SheetView.$is("Form")(view) ? view.signedOut.length : 0).toBe(
        answered && signedIn > 0 ? signedOut : 0
      );
    }
  );
});
