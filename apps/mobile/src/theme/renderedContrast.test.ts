import { expect, mock, test } from "bun:test";
import { Predicate } from "effect";
import { Children, createElement, isValidElement, type ReactNode } from "react";
import { session } from "../home/fixtures.testing.ts";
import { mount } from "../hookHarness.testing.ts";
import { ReplyView } from "../review/reply.ts";
import { finding, summary } from "../review/review.testing.ts";
import { queueItem } from "../review/ReviewTab/queue.ts";
import * as hosts from "../runtime/hosts.tsx";
import { expand, mockNative, texts } from "../settings/telemetry/render.testing.ts";
import { themes } from "./appearance.ts";
import { GUARDED_FILES, placedComponents } from "./colourUse.testing.ts";
import { composite, contrast, LARGE_CONTRAST, TEXT_CONTRAST } from "./contrast.ts";

let colours = themes.light;

mockNative(
  () => colours,
  (key) => (key === "polarisDevAccept" ? "1" : undefined)
);

void mock.module("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ bottom: 0 }),
}));

void mock.module("../motion/index.ts", () => ({ haptics: {} }));

// Bun keeps one export set per mocked module across a single-process run, so mock every export.
// The hooks that read a connection stay real: the files after this one mount them.
void mock.module("../runtime/hosts.tsx", () => ({
  ...hosts,
  HostsProvider: ({ children }: { readonly children: unknown }) => children,
  GalleryHosts: ({ children }: { readonly children: unknown }) => children,
  useHostRegistry: () => ({ hosts: [] }),
  useHosts: () => [],
  useHost: () => null,
}));

void mock.module("../review/useSubmissions.ts", () => ({
  useReviewSubmissions: () => ({ state: () => null }),
}));

void mock.module("../review/accept/CriticalConfirmation.tsx", () => ({
  CriticalConfirmation: () => null,
}));

const { Decoration } = await import("./Decoration.tsx");

test("Decoration drops even untyped children instead of fading them", () => {
  const content = createElement("Pressable", null, createElement("Text", null, "Retry"));
  const decoration = createElement(Decoration, { alpha: 0.4, style: {} }, content);
  expect(texts(expand(decoration))).toEqual([]);
});

const { ActionBar } = await import("../review/ActionBar.tsx");

const { QueueAccept } = await import("../review/ReviewTab/actions.tsx");

const { AcceptChip, AcceptDemo } = await import("../review/accept/index.ts");

const item = queueItem(
  {
    kind: "session",
    key: "garden/s",
    hostId: "garden",
    hostName: "garden",
    workspaceName: "orchard",
    session: session({ id: "s", turnCount: 3, acceptedThroughIndex: 0 }),
    approval: null,
    replyPreview: null,
    since: 0,
    stale: false,
    connection: "connected",
  },
  {
    turnId: "s-t3",
    number: 3,
    files: null,
    risk: { kind: "summary", summary: summary("completed", [finding("c", "critical")]) },
  }
);

const bar = () =>
  createElement(ActionBar, {
    accept: { kind: "paused", critical: 1 },
    turnNumber: 3,
    criticals: 1,
    bottomInset: 0,
    alone: false,
    notice: null,
    onAccept: () => undefined,
    reply: ReplyView.Closed({ canOpen: true }),
    onReply: () => undefined,
  });

const queue = () => createElement(QueueAccept, { item });

const cases = [
  ["review/ActionBar.tsx", bar, "ground"],
  ["review/ReviewTab/actions.tsx", queue, "raised"],
  ["review/ReviewTab/actions.tsx", queue, "well"],
  ["review/accept/demo.tsx", () => createElement(AcceptDemo), "ground"],
] as const;

interface Paint {
  readonly backgroundColor?: string;
  readonly color?: string;
  readonly opacity?: number;
}

type Style = Paint | Array<Style | false | null>;

interface Props {
  readonly children?: ReactNode;
  readonly style?: Style | ((state: { pressed: boolean }) => Style);
  readonly fill?: string;
}

const flatten = (style: Style | null | false | undefined): Paint => {
  if (!style) return {};

  if (Array.isArray(style))
    return style.reduce<Paint>((paint, part) => Object.assign(paint, flatten(part)), {});

  return style;
};

interface Layer {
  readonly background: string;
  readonly opacity: number;
}

// Composite each group onto its parent *after* drawing its contents, including its own background.
const pixels = (layers: readonly Layer[], ink?: string): string => {
  const top = layers.at(-1)?.background ?? colours.ground;

  return layers.reduceRight(
    (pixel, layer, index) =>
      composite(pixel, layers[index - 1]?.background ?? colours.ground, layer.opacity),
    ink ? composite(ink, top) : top
  );
};

const measure = (root: ReactNode, base: string, pressed: boolean, dropInverted = false) => {
  const ratios: number[] = [];

  const visit = (node: ReactNode, layers: readonly Layer[], chip: boolean) => {
    if (!isValidElement<Props>(node)) return;

    if (Predicate.isFunction(node.type)) {
      const isChip = node.type === AcceptChip;
      const props = isChip && dropInverted ? { ...node.props, inverted: false } : node.props;
      // SAFETY: this fixture mounts only synchronous function components with their own JSX props.
      const render = node.type as (props: Props) => ReactNode;
      visit(render(props), layers, chip || isChip);

      return;
    }

    const { style, fill, children } = node.props;
    const paint = flatten(Predicate.isFunction(style) ? style({ pressed }) : style);
    const under = layers.at(-1)?.background ?? base;

    const next = [
      ...layers,
      {
        background: paint.backgroundColor ? composite(paint.backgroundColor, under) : under,
        opacity: paint.opacity ?? 1,
      },
    ];

    const ink = node.type === "Text" ? paint.color : fill;

    if (chip && ink) ratios.push(contrast(pixels(next, ink), pixels(next)));
    Children.forEach(children, (child) => visit(child, next, chip));
  };

  mount(() => visit(root, [{ background: base, opacity: 1 }], false));

  return ratios;
};

test("every caller that places a chip has a render case", () => {
  const callers = GUARDED_FILES.filter((file) =>
    placedComponents(file).has("review/accept/AcceptChip.tsx")
  );

  expect(new Set<string>(cases.map(([file]) => file))).toEqual(new Set(callers));
});

for (const [theme, palette] of Object.entries(themes)) {
  test.each(cases)(
    `${theme}: %s renders its Critical glyph and count at AA`,
    (_file, render, base) => {
      colours = palette;

      for (const pressed of [false, true]) {
        const ratios = measure(render(), palette[base], pressed);
        expect(ratios).toHaveLength(2);
        expect(ratios[0]).toBeGreaterThanOrEqual(LARGE_CONTRAST);
        expect(ratios[1]).toBeGreaterThanOrEqual(TEXT_CONTRAST);
      }
    }
  );
}

test("the actual ActionBar rejects a missing inverted prop and a faded ancestor", () => {
  colours = themes.light;
  const faded = createElement("View", { style: { opacity: 0.5 } }, bar());
  expect(measure(bar(), colours.ground, false, true)[1]).toBeLessThan(TEXT_CONTRAST);
  expect(measure(faded, colours.ground, false)[1]).toBeLessThan(TEXT_CONTRAST);
});
