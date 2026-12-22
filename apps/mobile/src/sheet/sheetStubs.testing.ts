/**
 * The one stand-in for `sheet/index.tsx` in tests, as host elements a test walks into. Module mocks
 * outlive their file in a one-process run, so every file must mock the same parts, and all of them:
 * a second `FormSheet` makes an earlier file's harness take a closed sheet for an open one.
 */
export const sheetStubs = {
  FormSheet: "FormSheet",
  HeroWell: "HeroWell",
  SheetDemo: "SheetDemo",
  SheetHeader: "SheetHeader",
  SheetKicker: "SheetKicker",
  StatusFooter: "StatusFooter",
  StatusItem: "StatusItem",
  Well: "Well",
  useSheetOpen: () => false,
};
