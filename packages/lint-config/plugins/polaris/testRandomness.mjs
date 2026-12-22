import { constValue, importOf, isGlobalMember, propertyOf, testRule } from "./testAst.mjs";
import { isWallClock } from "./testTime.mjs";

const isMathRandom = (context, node) => isGlobalMember(context, node, "Math", "random");

export const noTestMathRandom = testRule(
  "Use reproducibly seeded randomness in tests instead of Math.random().",
  (context, report) => ({
    CallExpression(node) {
      if (isMathRandom(context, node.callee)) report(node);
    },
  })
);

const CHECK_METHODS = new Set(["assert", "check"]);

function isFastCheck(context, callee) {
  const binding = importOf(context, callee);

  if (binding?.from === "fast-check") return CHECK_METHODS.has(binding.name);

  if (!CHECK_METHODS.has(propertyOf(callee))) return false;

  const object = importOf(context, callee.object);

  return (
    object?.from === "fast-check" &&
    ["ImportDefaultSpecifier", "ImportNamespaceSpecifier"].includes(object.name)
  );
}

function isSharedSeed(context, node) {
  if (node?.type !== "CallExpression") return false;

  const binding = importOf(context, node.callee);

  return binding?.name === "pbtSeed" && /(?:^|\/)pbt(?:\.ts)?$/.test(binding.from);
}

function isDynamicSeed(context, node, depth = 0) {
  const value = constValue(context, node);

  if (depth > 4) return false;

  if (isWallClock(context, value)) return true;

  if (value?.type === "CallExpression") {
    return (
      isMathRandom(context, value.callee) ||
      (value.callee.name === "Number" && isDynamicSeed(context, value.arguments[0], depth + 1))
    );
  }

  if (!["BinaryExpression", "LogicalExpression"].includes(value?.type)) return false;

  return (
    isDynamicSeed(context, value.left, depth + 1) || isDynamicSeed(context, value.right, depth + 1)
  );
}

function seedProperty(context, property, depth) {
  if (property.type === "SpreadElement") return seedStatus(context, property.argument, depth + 1);

  const key = property.key.value ?? (!property.computed && property.key.name);

  if (key === "seed") return isDynamicSeed(context, property.value) ? "random" : "supplied";

  if (property.computed && property.key.type !== "Literal") return "unknown";

  return "absent";
}

function seedStatus(context, options, depth = 0) {
  const value = constValue(context, options);

  if (!value) return "absent";

  if (isSharedSeed(context, value)) return "supplied";

  if (depth > 4 || value.type !== "ObjectExpression") return "unknown";

  for (const property of [...value.properties].reverse()) {
    const status = seedProperty(context, property, depth);

    if (status !== "absent") return status;
  }

  return "absent";
}

export const seedFastCheck = testRule(
  "Pass the shared pbtSeed() options or a fixed seed to fast-check; don't use its random default.",
  (context, report) => {
    let configured = false;
    const checks = [];

    return {
      CallExpression(node) {
        const { callee } = node;
        const binding = importOf(context, callee.object ?? callee);

        if (
          binding?.from === "fast-check" &&
          (binding.name === "configureGlobal" || propertyOf(callee) === "configureGlobal")
        ) {
          const status = seedStatus(context, node.arguments[0]);

          if (status === "random") report(node);

          configured ||= status === "supplied" || status === "unknown";
        }

        if (!isFastCheck(context, callee)) return;

        const status = seedStatus(context, node.arguments[1]);

        if (status === "random") report(node);

        if (status === "absent") checks.push(node);
      },
      "Program:exit"() {
        if (!configured) checks.forEach(report);
      },
    };
  }
);
