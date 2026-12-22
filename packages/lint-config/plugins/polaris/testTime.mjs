import { constValue, isBunImport, isGlobalMember, propertyOf, testRule } from "./testAst.mjs";

const ORDER_MATCHERS = new Set([
  "toBeGreaterThan",
  "toBeGreaterThanOrEqual",
  "toBeLessThan",
  "toBeLessThanOrEqual",
  "toBeCloseTo",
]);

export const isWallClock = (context, node) =>
  node?.type === "CallExpression" &&
  (isGlobalMember(context, node.callee, "Date", "now") ||
    isGlobalMember(context, node.callee, "performance", "now"));

function isElapsed(context, node, depth = 0) {
  const value = constValue(context, node);

  if (depth > 4 || value?.type !== "BinaryExpression") return false;

  if (value.operator === "-" && isWallClock(context, constValue(context, value.left))) {
    return value.right.type === "Identifier" || isWallClock(context, value.right);
  }

  if (!["-", "+", "*", "/"].includes(value.operator)) return false;

  return isElapsed(context, value.left, depth + 1) || isElapsed(context, value.right, depth + 1);
}

function isNumber(context, node, depth = 0) {
  const value = constValue(context, node);

  if (depth > 4) return false;

  if (value?.type === "Literal") return Number.isFinite(value.value);

  return (
    value?.type === "BinaryExpression" &&
    ["-", "+", "*", "/"].includes(value.operator) &&
    isNumber(context, value.left, depth + 1) &&
    isNumber(context, value.right, depth + 1)
  );
}

function controlsWallClock(context, node) {
  const { callee } = node;
  const method = propertyOf(callee);

  if (method === "useFakeTimers" || method === "setSystemTime") return true;

  if (isBunImport(context, callee, "setSystemTime")) return true;

  return (
    isBunImport(context, callee, "spyOn") &&
    ["Date", "performance"].includes(node.arguments[0]?.name) &&
    node.arguments[1]?.value === "now"
  );
}

export const noStopwatchAssertion = testRule(
  "Assert operation counts or use a controlled clock, not an elapsed wall-clock threshold.",
  (context, report) => {
    let controlled = false;
    const matches = [];

    return {
      CallExpression(node) {
        if (controlsWallClock(context, node)) controlled = true;

        if (!ORDER_MATCHERS.has(propertyOf(node.callee))) return;

        const expect = node.callee.object;

        if (expect.type !== "CallExpression" || !isBunImport(context, expect.callee, "expect")) {
          return;
        }

        if (isNumber(context, node.arguments[0]) && isElapsed(context, expect.arguments[0])) {
          matches.push(node);
        }
      },
      "Program:exit"() {
        if (!controlled) matches.forEach(report);
      },
    };
  }
);
