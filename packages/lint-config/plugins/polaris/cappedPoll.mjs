// polaris/no-capped-poll: a test's poll ends when its condition holds, not after N tries or N seconds.
// See packages/lint-config/README.md.

import { FUNCTIONS, NIGHTLY_TEST, onlyExpression, bindingOf, sleepOf } from "./fixedSleep.mjs";
import { constValue, isTestFile } from "./testAst.mjs";
import { isWallClock } from "./testTime.mjs";

/** Opt-in suites on a signed-in Harness, and pages opened by hand: CI never runs them. */
const NOT_IN_CI = /(\.e2e\.test\.tsx?|(^|[\\/.])live\.testing\.tsx?)$/;

const LOOPS = new Set([
  "WhileStatement",
  "DoWhileStatement",
  "ForStatement",
  "ForOfStatement",
  "ForInStatement",
]);

const ORDER = new Set(["<", "<=", ">", ">=", "==", "===", "!=", "!=="]);

const EXITS = new Set(["BreakStatement", "ReturnStatement", "ThrowStatement"]);

const SKIPPED_KEYS = new Set(["parent", "loc", "range", "tokens", "comments"]);

const MAX_DEPTH = 4;

const MESSAGE =
  "This poll gives up after a number of tries or an elapsed time, a hidden limit a slow runner " +
  "hits. Wait on the event, or poll with no cap (`while (!done()) await Bun.sleep(5)`) so the " +
  "test's own timeout is the only limit.";

function childrenOf(node) {
  return Object.entries(node).flatMap(([key, value]) => {
    if (SKIPPED_KEYS.has(key)) return [];

    return (Array.isArray(value) ? value : [value]).filter((child) => child?.type !== undefined);
  });
}

/** Whether `matches` holds for a node or one below it; `enter` says which nodes to look inside. */
function some(node, matches, enter = () => true) {
  if (!node) return false;

  if (matches(node)) return true;

  return enter(node) && childrenOf(node).some((child) => some(child, matches, enter));
}

const outsideFunctions = (node) => !FUNCTIONS.has(node.type);

/** Whether a node pauses: a sleep, or a call to a local `const tick = () => Bun.sleep(5)`. */
function pauses(context, node, depth = 0) {
  const scope = context.sourceCode.getScope(node);

  if (sleepOf(node, scope) !== null) return true;

  if (depth > MAX_DEPTH || node.type !== "CallExpression") return false;

  const helper = node.callee.type === "Identifier" ? bindingOf(node.callee.name, scope) : null;
  const inner = FUNCTIONS.has(helper?.type) ? onlyExpression(helper.body) : null;

  return inner !== null && pauses(context, inner, depth + 1);
}

/** The names a loop counts with: `i++`, `tries -= 1`. `offset += write(…)` is progress, not a count. */
function countersOf(loop) {
  const names = new Set();

  some(loop, (node) => {
    if (node.type === "UpdateExpression") names.add(node.argument.name);

    if (
      node.type === "AssignmentExpression" &&
      ["+=", "-="].includes(node.operator) &&
      !some(node.right, (at) => at.type === "CallExpression")
    ) {
      names.add(node.left.name);
    }

    return false;
  });

  names.delete(undefined);

  return names;
}

const isCounter = (counters) => (node) =>
  counters.has(node.type === "UpdateExpression" ? node.argument.name : node.name);

const readsClock = (context) => (node) =>
  isWallClock(context, node) || isWallClock(context, constValue(context, node));

/** `&&` and `||` split into the conditions they join. */
function conditionsOf(node) {
  if (!node) return [];

  if (node.type === "LogicalExpression") {
    return [...conditionsOf(node.left), ...conditionsOf(node.right)];
  }

  return node.type === "UnaryExpression" && node.operator === "!"
    ? conditionsOf(node.argument)
    : [node];
}

/** Which limit one condition sets: a "count", a "clock", or none. */
function limitOf(context, condition, counters) {
  const counts = isCounter(counters);

  if (counts(condition)) return "count";

  if (condition.type !== "BinaryExpression" || !ORDER.has(condition.operator)) return null;

  if (some(condition, readsClock(context), outsideFunctions)) return "clock";

  return counts(condition.left) || counts(condition.right) ? "count" : null;
}

/** The conditions of the `if`s that leave the loop from inside it. */
function exitConditions(loop) {
  const conditions = [];

  some(
    loop.body,
    (node) => {
      const leaves = (branch) => some(branch, (at) => EXITS.has(at.type), outsideFunctions);

      if (node.type === "IfStatement" && (leaves(node.consequent) || leaves(node.alternate))) {
        conditions.push(...conditionsOf(node.test));
      }

      return false;
    },
    outsideFunctions
  );

  return conditions;
}

/** Whether a loop that pauses also gives up. A plain repeat, with nothing to wait for, doesn't. */
function givesUp(context, loop) {
  const counters = countersOf(loop);
  const limit = (condition) => limitOf(context, condition, counters);
  const tests = conditionsOf(loop.test).map(limit);
  const exits = exitConditions(loop).map(limit);

  if ([...tests, ...exits].includes("clock")) return true;

  const bounded = loop.type.startsWith("ForO") || loop.type === "ForInStatement";
  const waits = [...tests, ...exits].includes(null);

  return waits && (bounded || tests.includes("count") || exits.includes("count"));
}

/** `Effect.retry({ times, schedule })` and `Effect.repeat`: the same poll, spelled as an option. */
function isCappedRetry(node) {
  const { callee } = node;

  if (callee.type !== "MemberExpression" || callee.object.name !== "Effect") return false;

  if (!["retry", "repeat"].includes(callee.property.name)) return false;

  const options = node.arguments.find((argument) => argument.type === "ObjectExpression");
  const given = new Set(options?.properties.map((property) => property.key?.name));

  return given.has("times") && given.has("schedule");
}

export const noCappedPoll = {
  meta: {
    type: "problem",
    docs: { description: "A poll in a test has no cap on its tries or its time." },
  },
  create(context) {
    const { filename } = context;

    if (!isTestFile(filename) || NIGHTLY_TEST.test(filename) || NOT_IN_CI.test(filename)) return {};

    const check = (loop) => {
      // An inner loop's pause is that loop's poll, not this one's.
      const enter = (node) => node === loop.body || !LOOPS.has(node.type);

      if (!some(loop.body, (node) => pauses(context, node), enter)) return;

      if (givesUp(context, loop)) context.report({ node: loop, message: MESSAGE });
    };

    return {
      ...Object.fromEntries([...LOOPS].map((type) => [type, check])),
      CallExpression(node) {
        if (isCappedRetry(node)) context.report({ node, message: MESSAGE });
      },
    };
  },
};
