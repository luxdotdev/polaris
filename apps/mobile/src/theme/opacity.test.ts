import { expect, test } from "bun:test";
import { Glob } from "bun";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript-js";
import { SRC } from "./modules.testing.ts";

// Exempt a single paint, never a file. Removing, changing or duplicating one requires review.
type Exemption = readonly [file: string, paint: string, reason: string];

const disabledStyles: readonly Exemption[] = [
  ["aside/AsideSheet.tsx", "dim.opacity: 0.4", "disabled Clear aside"],
  ["composer/ControlRow.tsx", "dim.opacity: 0.4", "disabled send"],
  ["composer/ModelSheet.tsx", "dim.opacity: 0.45", "disabled options"],
  ["computerUse/ComputerUseApproval.tsx", "waiting.opacity: 0.55", "disabled answers"],
  ["constellation/output/ask.tsx", "off.opacity: 0.5", "disabled send"],
  ["duo/Monitor.tsx", "waiting.opacity: 0.55", "disabled answers only, never Reply"],
  ["home/ui/ApprovalActions.tsx", "waiting.opacity: 0.55", "disabled answers"],
  ["shared/ShareSheet.tsx", "disabled.opacity: 0.45", "disabled Share"],
  ["shared/ThreadParts.tsx", "disabled.opacity: 0.45", "disabled comment"],
  ["thread/PendingRequests.tsx", "waiting.opacity: 0.55", "disabled answers"],
  ["thread/SecretCard.tsx", "waiting.opacity: 0.55", "disabled answer"],
];

/** Translucent SVG paints: a scrim over scrolled content, art, or a mark's unlit part. */
const svgPaints: readonly Exemption[] = [
  [
    "composer/ControlRow.tsx",
    "Path.strokeOpacity={i < lit ? 1 : 0.15}",
    "unlit segments; the label says the share",
  ],
  ["diff/FileDiffScreen.tsx", "Stop.stopOpacity={0}", "scrim over scrolled rows"],
  ["diff/FileDiffScreen.tsx", "Stop.stopOpacity={0.9}", "scrim over scrolled rows"],
  ["diff/FileDiffScreen.tsx", "Stop.stopOpacity={1}", "scrim over scrolled rows"],
  ["dither/Dither.tsx", "Path.fillOpacity={layer.alpha}", "dither texture"],
  ["home/ui/rows.tsx", "Stop.stopOpacity={0.09}", "working row's wash, under its words"],
  ["home/ui/rows.tsx", "Stop.stopOpacity={0}", "working row's wash, under its words"],
  ["home/ui/rows.tsx", "Path.fillOpacity={0.29}", "working row's wash, under its words"],
  ["horizon/index.tsx", "Stop.stopOpacity={0}", "the scene's mask"],
  ["horizon/index.tsx", "Stop.stopOpacity={1}", "the scene's mask"],
  ["link/Sky.tsx", "Rect.fillOpacity={opacity * STAR_OPACITY[name]}", "sky's stars"],
  ["link/Star.tsx", "Path.fillOpacity={layer.alpha}", "star glow"],
  ["link/Star.tsx", "Stop.stopOpacity={0.28}", "star rays"],
  ["link/Star.tsx", "Stop.stopOpacity={0}", "star rays"],
  ["review/ActionBar.tsx", "Stop.stopOpacity={0}", "scrim over scrolled content"],
  ["review/ActionBar.tsx", "Stop.stopOpacity={0.9}", "scrim over scrolled content"],
  ["review/ActionBar.tsx", "Stop.stopOpacity={1}", "scrim over scrolled content"],
  [
    "starChart/WaveChart.tsx",
    "G.strokeOpacity={EDGE_OPACITY}",
    "dependency lines; the Task list indents by them",
  ],
  [
    "starChart/glyph.tsx",
    "Circle.fillOpacity={WORKING_GROUND}",
    "ground the working dither moves on",
  ],
  [
    "thread/chrome/ScrollEdge.tsx",
    "Stop.stopOpacity={glass ? TINT : 1}",
    "scrim over the transcript",
  ],
  ["thread/chrome/ScrollEdge.tsx", "Stop.stopOpacity={0}", "scrim over the transcript"],
  ["visualization/VisualizationCard.tsx", "Stop.stopOpacity={0}", "scrim at a clipped card's foot"],
  ["visualization/VisualizationCard.tsx", "Stop.stopOpacity={1}", "scrim at a clipped card's foot"],
];

const exemptions: readonly Exemption[] = [
  ...disabledStyles,
  ["theme/Decoration.tsx", "opacity: alpha", "childless background pixels"],
  ["composer/ModelSheet.tsx", "hidden.opacity: 0", "absent checkmark"],
  ["newSession/WorkspaceSheet.tsx", "hidden.opacity: 0", "absent checkmark"],
  ["thread/Rise.tsx", "opacity: opacity.value", "horizon exit to zero"],
  [
    "thread/Rise.tsx",
    'opacity: interpolate(p, [0, 0.1], [0, 1], "clamp")',
    "celestial entrance from zero",
  ],
  ["thread/chrome/ThreadChrome.tsx", "opacity: progress.get()", "header hide/show"],
  ["thread/chrome/ThreadHeader.tsx", "slotEmpty.opacity: 0", "empty landing slot"],
  ["thread/chrome/ThreadHeader.tsx", "slotAway.opacity: 0.35", "celestial only"],
  ["celestial/Celestial.tsx", "opacity: alpha", "animated celestial art only"],
  ["dither/Dither.tsx", "opacity: dim ? 0.5 : 1", "dither texture"],
  ["dither/Dither.tsx", "opacity", "dither entrance/exit"],
  ["duo/MonitorSky.tsx", "G.opacity={night ? palette.stars * 0.55 : palette.stars}", "sky's stars"],
  ["duo/MonitorSky.tsx", "Circle.opacity={opacity}", "single star"],
  ["link/Star.tsx", "rest.opacity: 1", "star animation stop"],
  ["link/Star.tsx", "twinkle.opacity: 1", "star animation stop"],
  ["link/Star.tsx", "bright.opacity: 1", "star animation stop"],
  ["link/Star.tsx", "dim.opacity: 0.35", "star animation stop"],
  ["link/Star.tsx", "opacity", "star halo"],
  ["link/Star.tsx", "opacity", "animated star"],
  ["link/Star.tsx", "Halo.opacity={halo}", "animated halo"],
  ["states/StatePanel.tsx", "celestials.opacity: CELESTIAL_OPACITY", "empty-state celestial"],
  ["thread/TranscriptCards.tsx", "Rect.opacity={0.4}", "dotted line between stars"],
  ...svgPaints,
];

/** `opacity`, or an SVG paint's own: `fillOpacity`, `strokeOpacity`, `stopOpacity`. */
const OPACITY = /^(?:opacity|(?:fill|stroke|stop|flood)Opacity)$/;

const isOpacity = (name: ts.PropertyName | ts.JsxAttributeName) => {
  const key = ts.isComputedPropertyName(name) ? name.expression : name;

  return (ts.isIdentifier(key) || ts.isStringLiteralLike(key)) && OPACITY.test(key.text);
};

type Truth = (atoms: ReadonlyMap<string, boolean>) => boolean;

/** A condition as a function of its leaves, each leaf's source text collected in `atoms`. */
const truthOf = (node: ts.Expression, atoms: Set<string>): Truth => {
  if (ts.isParenthesizedExpression(node)) return truthOf(node.expression, atoms);

  if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken) {
    const inner = truthOf(node.operand, atoms);

    return (at) => !inner(at);
  }

  if (ts.isBinaryExpression(node)) {
    const both = node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken;

    if (both || node.operatorToken.kind === ts.SyntaxKind.BarBarToken) {
      const left = truthOf(node.left, atoms);
      const right = truthOf(node.right, atoms);

      return both ? (at) => left(at) && right(at) : (at) => left(at) || right(at);
    }
  }

  const text = node.getText();
  atoms.add(text);

  return (at) => at.get(text) === true;
};

/** Every way the atoms can be true or false. */
const assignments = (atoms: ReadonlySet<string>): ReadonlyArray<ReadonlyMap<string, boolean>> =>
  [...atoms].reduce<ReadonlyArray<ReadonlyMap<string, boolean>>>(
    (all, atom) =>
      all.flatMap((at) => [new Map([...at, [atom, true]]), new Map([...at, [atom, false]])]),
    [new Map()]
  );

/** When a style in `off && style`, `off ? style : null` or `on ? null : style` applies. */
const appliesWhen = (node: ts.Expression, atoms: Set<string>): Truth | null => {
  const guard = node.parent;

  if (
    ts.isBinaryExpression(guard) &&
    guard.right === node &&
    guard.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken
  )
    return truthOf(guard.left, atoms);

  if (!ts.isConditionalExpression(guard) || guard.condition === node) return null;
  const condition = truthOf(guard.condition, atoms);

  return guard.whenTrue === node ? condition : (at) => !condition(at);
};

// On a parent, or on a control that can still be pressed, a fade hides something in use.
const onDisabledControl = (node: ts.PropertyAccessExpression) => {
  const atoms = new Set<string>();
  const faded = appliesWhen(node, atoms);
  const attr = ts.findAncestor(node, ts.isJsxAttribute);

  if (
    faded === null ||
    attr?.name.getText() !== "style" ||
    attr.parent.parent.tagName.getText() !== "Pressable"
  )
    return false;

  const disabled = attr.parent.properties.find(
    (prop) => ts.isJsxAttribute(prop) && prop.name.getText() === "disabled"
  );

  if (disabled === undefined || !ts.isJsxAttribute(disabled)) return false;
  const value = disabled.initializer;

  if (value === undefined) return true;

  if (!ts.isJsxExpression(value) || value.expression === undefined) return false;
  const off = truthOf(value.expression, atoms);

  return assignments(atoms).every((at) => !faded(at) || off(at));
};

const paints = (file: string, text: string): string[] => {
  if (!/opacity/i.test(text)) return [];
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const found: string[] = [];

  const disabled = new Set(
    disabledStyles.flatMap(([path, paint]) =>
      path === file ? [`styles.${paint.split(".")[0]}`] : []
    )
  );

  const visit = (node: ts.Node) => {
    if (
      ts.isPropertyAccessExpression(node) &&
      disabled.has(node.getText()) &&
      !onDisabledControl(node)
    )
      found.push(`misplaced ${node.getText()}`);

    if (ts.isJsxAttribute(node) && isOpacity(node.name)) {
      found.push(`${node.parent.parent.tagName.getText()}.${node.getText()}`);
    }

    if (
      (ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) &&
      isOpacity(node.name)
    ) {
      const owner = node.parent.parent;
      const prefix = ts.isPropertyAssignment(owner) ? `${owner.name.getText()}.` : "";
      found.push(prefix + node.getText());
    }

    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      /[.[]['"]?(?:opacity|\w+Opacity)/.test(node.left.getText())
    )
      found.push(node.getText());
    ts.forEachChild(node, visit);
  };

  visit(source);

  return found.map((paint) => `${file}: ${paint}`);
};

test("no Mobile App content inherits opacity, including animated styles", () => {
  const found = [...new Glob("**/*.{ts,tsx}").scanSync(SRC)].flatMap((file) => {
    if (/\.(?:test|testing)\.ts$|(?:^|\/)colourPairs\.ts$/.test(file)) return [];

    return paints(file, readFileSync(join(SRC, file), "utf8"));
  });

  expect(found.sort()).toEqual(exemptions.map(([file, paint]) => `${file}: ${paint}`).sort());
});

test("the guard sees shorthand animated styles, named styles, computed keys and JSX props", () => {
  expect(
    paints(
      "demo.tsx",
      `const style = useAnimatedStyle(() => ({ opacity }));
    const s = { title: { opacity: 0.5 }, ["opacity"]: fade };
    const view = <Animated.View opacity={fade}><Text /></Animated.View>;`
    )
  ).toHaveLength(4);
});

test("a disabled-only style cannot migrate to a parent of the Reply button", () => {
  const file = "duo/Monitor.tsx";

  const source = `const styles = {waiting: {opacity: 0.55}};
    const buttons = <View style={live ? null : styles.waiting}><Pressable onPress={reply} /></View>`;

  expect(paints(file, source)).toContain(`${file}: misplaced styles.waiting`);
});

const DIMMED = "aside/AsideSheet.tsx";

const pressable = (disabled: string, style: string) =>
  `const styles = {dim: {opacity: 0.4}};
   const view = <Pressable ${disabled} style={[styles.chip, ${style}]} />;`;

test.each([
  ["another condition", "disabled={!ready}", "sending && styles.dim"],
  ["the opposite one", "disabled={!ready}", "ready ? styles.dim : null"],
  ["a wider one", "disabled={!ready && locked}", "!ready && styles.dim"],
  ["no disabled prop", "", "!ready && styles.dim"],
])("a fade under %s than its control's disabled is refused", (_, disabled, style) => {
  expect(paints(DIMMED, pressable(disabled, style))).toContain(`${DIMMED}: misplaced styles.dim`);
});

test.each([
  ["disabled={!ready}", "ready ? null : styles.dim"],
  ["disabled={locked || on}", "locked && !on && styles.dim"],
  ["disabled", "busy ? styles.dim : null"],
])("a fade that only shows while its control is disabled passes: %s, %s", (disabled, style) => {
  expect(paints(DIMMED, pressable(disabled, style))).toEqual([`${DIMMED}: dim.opacity: 0.4`]);
});

test("the guard sees an SVG paint's own opacity", () => {
  expect(
    paints(
      "demo.tsx",
      `const mark = <Path fillOpacity={0.2} strokeOpacity={dim} />;
    const fade = <Stop stopOpacity={0} />;`
    )
  ).toHaveLength(3);
});
