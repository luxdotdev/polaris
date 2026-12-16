import { expect, test } from "bun:test";
import { Glob } from "bun";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript-js";
import { SRC } from "./colourUse.testing.ts";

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
];

const isOpacity = (name: ts.PropertyName | ts.JsxAttributeName) => {
  const key = ts.isComputedPropertyName(name) ? name.expression : name;

  return (ts.isIdentifier(key) || ts.isStringLiteralLike(key)) && key.text === "opacity";
};

// A disabled style on a parent also fades the enabled actions and instructions inside it.
const onDisabledControl = (node: ts.PropertyAccessExpression) => {
  const guard = node.parent;

  if (
    !ts.isConditionalExpression(guard) &&
    !(
      ts.isBinaryExpression(guard) &&
      guard.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken
    )
  )
    return false;

  const attr = ts.findAncestor(guard, ts.isJsxAttribute);

  if (
    !attr ||
    attr.name.getText() !== "style" ||
    attr.parent.parent.tagName.getText() !== "Pressable"
  )
    return false;

  return attr.parent.properties.some(
    (prop) => ts.isJsxAttribute(prop) && prop.name.getText() === "disabled"
  );
};

const paints = (file: string, text: string): string[] => {
  if (!text.includes("opacity")) return [];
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
      /[.[]['"]?opacity/.test(node.left.getText())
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
