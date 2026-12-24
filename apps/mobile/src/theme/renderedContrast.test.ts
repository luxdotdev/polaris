import { afterAll, expect, test } from "bun:test";
import { Predicate } from "effect";
import { Children, createElement, isValidElement, type ReactNode } from "react";
import { session } from "../home/fixtures.testing.ts";
import { mount } from "../hookHarness.testing.ts";
import { ReplyView } from "../review/reply.ts";
import { finding, summary } from "../review/review.testing.ts";
import { queueItem } from "../review/ReviewTab/queue.ts";
import { native, resetNative } from "../runtime/native.testing.ts";
import { expand, isProvider, provided, texts } from "../settings/telemetry/render.testing.ts";
import {
  defaultAppearance,
  holdTheme,
  serializeAppearance,
  type ThemeName,
  themes,
} from "./appearance.ts";
import { GUARDED_FILES, placedComponents } from "./colourUse.testing.ts";
import { composite, contrast, LARGE_CONTRAST, TEXT_CONTRAST } from "./contrast.ts";

let theme: ThemeName = "light";

// The accept demo reads its launch argument as it loads.
native.settings.set("polarisDevAccept", "1");

afterAll(resetNative);

const { ThemeProvider } = await import("./ThemeProvider.tsx");

const { HostsProvider } = await import("../runtime/hosts.tsx");

/** `node` under the app's own providers, its stored appearance holding `theme`. */
const themed = (node: ReactNode) => {
  const text = serializeAppearance({ ...defaultAppearance, ...holdTheme(theme) });
  const store = { read: () => text, write: async () => undefined };

  const hosted = { children: node };
  const appearance = { store, children: createElement(HostsProvider, hosted) };

  return createElement(ThemeProvider, appearance);
};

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
  const top = layers.at(-1)?.background ?? themes[theme].ground;

  return layers.reduceRight(
    (pixel, layer, index) =>
      composite(pixel, layers[index - 1]?.background ?? themes[theme].ground, layer.opacity),
    ink ? composite(ink, top) : top
  );
};

const measure = (root: ReactNode, base: string, pressed: boolean, dropInverted = false) => {
  const ratios: number[] = [];

  const visit = (node: ReactNode, layers: readonly Layer[], chip: boolean) => {
    if (!isValidElement<Props>(node)) return;

    if (isProvider(node)) {
      provided(node, () => visit(node.props.children, layers, chip));

      return;
    }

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

  mount(() => visit(themed(root), [{ background: base, opacity: 1 }], false));

  return ratios;
};

test("every caller that places a chip has a render case", () => {
  const callers = GUARDED_FILES.filter((file) =>
    placedComponents(file).has("review/accept/AcceptChip.tsx")
  );

  expect(new Set<string>(cases.map(([file]) => file))).toEqual(new Set(callers));
});

for (const [name, palette] of Object.entries(themes)) {
  test.each(cases)(
    `${name}: %s renders its Critical glyph and count at AA`,
    (_file, render, base) => {
      // SAFETY: the keys of `themes` are the theme names.
      theme = name as ThemeName;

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
  theme = "light";
  const faded = createElement("View", { style: { opacity: 0.5 } }, bar());
  expect(measure(bar(), themes.light.ground, false, true)[1]).toBeLessThan(TEXT_CONTRAST);
  expect(measure(faded, themes.light.ground, false)[1]).toBeLessThan(TEXT_CONTRAST);
});
