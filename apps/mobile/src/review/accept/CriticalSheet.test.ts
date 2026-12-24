import { expect, test } from "bun:test";
import { isValidElement } from "react";
import { rendered } from "../../hookHarness.testing.ts";
import type { FormSheetProps } from "../../sheet/FormSheet.tsx";
import { formSheetOptions } from "../../sheet/options.ts";

const { FormSheet } = await import("../../sheet/FormSheet.tsx");

const { CriticalSheet } = await import("./CriticalSheet.tsx");

test("a drag can't dismiss the Critical confirmation: it ends through its actions (RV5)", () => {
  const sheet = rendered(() =>
    CriticalSheet({ open: true, onCancel: () => undefined, height: 320, children: null })
  );

  if (!isValidElement<FormSheetProps>(sheet) || sheet.type !== FormSheet)
    throw new Error("the Critical confirmation is not a FormSheet");

  // FormSheet's own default when the prop is left out.
  const dismissible = sheet.props.dismissible ?? true;
  const presentation = { detents: [0.4], initialIndex: 0, scrim: true, dismissible };

  expect(formSheetOptions(presentation, "").gestureEnabled).toBe(false);
});
