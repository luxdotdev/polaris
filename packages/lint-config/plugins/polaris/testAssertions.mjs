import { isBunImport, propertyOf, testRule } from "./testAst.mjs";

const EQUALITY_MATCHERS = new Set(["toBe", "toEqual", "toStrictEqual"]);

function isPrimitive(node) {
  return node?.type === "Literal" && !node.regex;
}

function isTautology(matcher, actual, expected) {
  if (matcher === "toBeDefined") {
    return isPrimitive(actual) || ["ArrayExpression", "ObjectExpression"].includes(actual?.type);
  }

  return (
    EQUALITY_MATCHERS.has(matcher) &&
    isPrimitive(actual) &&
    isPrimitive(expected) &&
    Object.is(actual.value, expected.value)
  );
}

export const noTautologicalAssertion = testRule(
  "This assertion cannot verify code under test. Assert an observable result instead.",
  (context, report) => ({
    CallExpression(node) {
      const matcher = propertyOf(node.callee);
      const expect = node.callee.object;

      if (expect?.type !== "CallExpression" || !isBunImport(context, expect.callee, "expect"))
        return;

      if (isTautology(matcher, expect.arguments[0], node.arguments[0])) report(node);
    },
  })
);

export const noEmptyTest = testRule(
  "An empty test cannot catch a regression. Test an observable outcome or declare it with test.todo().",
  (context, report) => ({
    CallExpression(node) {
      if (!isBunImport(context, node.callee, "test") && !isBunImport(context, node.callee, "it"))
        return;

      const body = node.arguments[1]?.body;

      if (body?.type === "BlockStatement" && body.body.length === 0) report(node);
    },
  })
);
