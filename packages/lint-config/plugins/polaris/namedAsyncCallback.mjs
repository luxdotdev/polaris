// polaris/named-async-callback: name callbacks passed to timers, promises and events (ENG-1401).
// Anonymous deferred callbacks show up as `(anonymous)` in CPU profiles with no named caller.

const TIMERS = new Set(["setTimeout", "setInterval", "setImmediate", "queueMicrotask"]);

const GLOBALS = new Set(["globalThis", "global", "window", "self"]);

const LISTENERS = new Set(["addEventListener", "on", "once"]);

const PROMISE_SINGLE_CALLBACK = new Set(["catch", "finally"]);

/** Effect namespaces whose `.catch` is a combinator, not `Promise.prototype.catch`. */
const NON_PROMISE_NAMESPACES = new Set(["Effect", "Stream", "Layer", "Cause", "Exit", "Schedule"]);

const MESSAGE =
  "Name this callback (`const onTick = () => …` or `function onTick() {}`): anonymous " +
  "deferred callbacks appear as `(anonymous)` in Daemon CPU profiles with no named caller.";

const unwrap = (node) => {
  if (!node) return null;

  if (
    node.type === "TSAsExpression" ||
    node.type === "TSSatisfiesExpression" ||
    node.type === "TSNonNullExpression" ||
    node.type === "TSTypeAssertion" ||
    node.type === "ParenthesizedExpression"
  ) {
    return unwrap(node.expression);
  }

  return node;
};

const isAnonymousFunction = (node) => {
  const value = unwrap(node);

  if (!value) return false;

  if (value.type === "ArrowFunctionExpression") return true;

  return value.type === "FunctionExpression" && value.id === null;
};

const isGlobalOrBare = (callee, matches) => {
  if (callee.type === "Identifier") return matches(callee.name);

  return (
    callee.type === "MemberExpression" &&
    !callee.computed &&
    callee.object.type === "Identifier" &&
    GLOBALS.has(callee.object.name) &&
    callee.property.type === "Identifier" &&
    matches(callee.property.name)
  );
};

const memberProperty = (callee) =>
  callee.type === "MemberExpression" && !callee.computed && callee.property.type === "Identifier"
    ? callee.property.name
    : null;

const isNonPromiseNamespace = (callee) =>
  callee.type === "MemberExpression" &&
  callee.object.type === "Identifier" &&
  NON_PROMISE_NAMESPACES.has(callee.object.name);

/** The callback arguments a CallExpression registers for deferred execution. */
const callCallbacks = (node) => {
  const { callee, arguments: args } = node;

  if (isGlobalOrBare(callee, (name) => TIMERS.has(name))) return [args[0]];

  if (isGlobalOrBare(callee, (name) => name === "addEventListener")) return [args[1]];

  const prop = memberProperty(callee);

  if (prop === null) return [];

  if (LISTENERS.has(prop)) return [args[1]];

  if (isNonPromiseNamespace(callee)) return [];

  if (prop === "then") return [args[0], args[1]];

  if (PROMISE_SINGLE_CALLBACK.has(prop)) return [args[0]];

  return [];
};

export const namedAsyncCallback = {
  meta: {
    type: "suggestion",
    docs: {
      description:
        "Require named functions for timer, Promise, and event listener callbacks so CPU profiles name them.",
    },
  },
  create(context) {
    const check = (arg) => {
      if (isAnonymousFunction(arg)) context.report({ node: arg, message: MESSAGE });
    };

    return {
      CallExpression(node) {
        for (const callback of callCallbacks(node)) check(callback);
      },
      NewExpression(node) {
        if (isGlobalOrBare(node.callee, (name) => name === "Promise")) check(node.arguments[0]);
      },
    };
  },
};
