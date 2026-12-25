import { expect, test } from "bun:test";
import type { ReactElement } from "react";
import { rendered } from "../hookHarness.testing.ts";

const { SectionHeader } = await import("./SectionHeader.tsx");

interface Rendered {
  readonly accessibilityRole?: string;
  readonly numberOfLines?: number;
  readonly ellipsizeMode?: string;
}

const render = (props: Parameters<typeof SectionHeader>[0]): Rendered =>
  // SAFETY: SectionHeader returns one Text element whose props are these.
  (rendered(() => SectionHeader(props)) as ReactElement<Rendered>).props;

test("a truncated header keeps its tail when asked to ellipsize in the middle", () => {
  const props = render({
    children: "build-host-eu-west-2",
    numberOfLines: 1,
    ellipsizeMode: "middle",
  });

  expect(props.numberOfLines).toBe(1);
  expect(props.ellipsizeMode).toBe("middle");
  expect(props.accessibilityRole).toBe("header");
});
