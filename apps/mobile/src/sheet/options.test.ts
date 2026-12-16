import { expect, test } from "bun:test";
import { formSheetOptions } from "./options.ts";

const presentation = { detents: [0.5, 1], initialIndex: 0, scrim: true };

test.each([
  { dismissible: true, drag: true },
  { dismissible: false, drag: false },
])(
  "a sheet with dismissible $dismissible: a drag down dismisses it: $drag",
  ({ dismissible, drag }) => {
    expect(formSheetOptions({ ...presentation, dismissible }, "").gestureEnabled).toBe(drag);
  }
);

test("a sheet without a scrim leaves the screen behind lit at every detent", () => {
  const lit = formSheetOptions({ ...presentation, dismissible: true, scrim: false }, "");
  const dimmed = formSheetOptions({ ...presentation, dismissible: true }, "");

  expect(lit.sheetLargestUndimmedDetentIndex).toBe("last");
  expect(dimmed.sheetLargestUndimmedDetentIndex).toBe("none");
});
