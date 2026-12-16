import { describe, expect, test } from "bun:test";
import { Predicate } from "effect";
import { Children, createElement, isValidElement, type ReactNode } from "react";
import type { ConnectionState } from "@polaris/protocol";
import { session } from "../../home/fixtures.testing.ts";
import { expand, mockNative } from "../../settings/telemetry/render.testing.ts";
import { queueItem } from "./queue.ts";

mockNative();

const { HeroMeta } = await import("./HeroMeta.tsx");

const HOST = "build-mac-in-the-long-hallway-by-the-north-window";

interface Style {
  readonly flexShrink?: number;
  readonly width?: string;
}

interface TextProps {
  readonly children?: ReactNode;
  readonly style?: Style | ReadonlyArray<Style | null>;
  readonly ellipsizeMode?: string;
}

const words = (node: ReactNode): string =>
  Children.toArray(node)
    .map((child) => {
      if (Predicate.isString(child) || Predicate.isNumber(child)) return String(child);

      return isValidElement<TextProps>(child) ? words(child.props.children) : "";
    })
    .join("");

const textsOf = (node: ReactNode): ReadonlyArray<TextProps> => {
  if (Array.isArray(node)) return node.flatMap(textsOf);

  if (!isValidElement<TextProps>(node)) return [];

  const inner = Children.toArray(node.props.children).flatMap(textsOf);

  return node.type === "Text" ? [node.props, ...inner] : inner;
};

/** The flexShrink a Text's styles resolve to, the last one winning as in React Native. */
const shrinkOf = (props: TextProps | undefined): number | undefined =>
  [props?.style ?? []]
    .flat()
    .reduce<number | undefined>((shrink, style) => style?.flexShrink ?? shrink, undefined);

const render = (connection: ConnectionState, stale: boolean, wraps = false) =>
  textsOf(
    expand(
      createElement(HeroMeta, {
        item: queueItem(
          {
            kind: "session",
            key: `${HOST}/s`,
            hostId: HOST,
            hostName: HOST,
            workspaceName: "polaris",
            session: session({ id: "s", turnCount: 9999, acceptedThroughIndex: 0 }),
            approval: null,
            replyPreview: null,
            since: 0,
            stale,
            connection,
          },
          {
            turnId: "s-t9999",
            number: 9999,
            files: { count: 1284, added: 123_456, removed: 98_765 },
            risk: { kind: "unreviewed" },
          }
        ),
        withHost: true,
        wraps,
      })
    )
  );

describe("the hero's meta line on a long Host and a huge diff", () => {
  test.each([
    ["reconnecting", "reconnecting"],
    ["needs-attention", "needs attention"],
    ["offline", "offline"],
  ] as const)("a %s Host keeps its state in a Text that never shrinks", (connection, word) => {
    const [away, detail, ...counts] = render(connection, true);

    expect(words(away?.children)).toBe(`${HOST} ${word}`);
    expect(shrinkOf(away)).toBe(0);
    expect(away?.ellipsizeMode).toBe("head");

    for (const large of [false, true]) {
      const [line] = render(connection, true, large);
      expect([line?.style].flat().some((style) => style?.width === "100%")).toBe(true);
    }

    expect(words(detail?.children)).toBe("Turn 9999 · 1,284 files");
    expect(detail?.ellipsizeMode).toBe("middle");
    expect(counts.map((count) => words(count.children))).toEqual(["+123,456", "−98,765"]);
  });

  test("a connected Host has no away part; the Host sits in the truncating line", () => {
    const [line] = render("connected", false);

    expect(words(line?.children)).toContain("Turn 9999 · build-mac-in-the-long");
    expect(line?.ellipsizeMode).toBe("middle");
  });
});
