import { constValue, isGlobal, isGlobalMember, stringLiteral, testRule } from "./testAst.mjs";

function isExternalHttp(node) {
  const value = stringLiteral(node);

  if (!value || !/^https?:\/\//i.test(value)) return false;

  try {
    const { hostname } = new URL(value);

    return !/^(localhost\.?|127\.(?:\d+\.){2}\d+|\[::1\])$/.test(hostname);
  } catch {
    return false;
  }
}

export const noExternalTestFetch = testRule(
  "Replace an external fetch in a test with an injected fake or a loopback server.",
  (context, report) => ({
    CallExpression(node) {
      const { callee } = node;

      if (
        !isGlobal(context, callee, "fetch") &&
        !isGlobalMember(context, callee, "globalThis", "fetch")
      )
        return;

      if (isExternalHttp(constValue(context, node.arguments[0]))) report(node);
    },
  })
);

function usesFixedPort(context, options) {
  const value = constValue(context, options);

  if (value?.type !== "ObjectExpression") return false;

  for (const property of [...value.properties].reverse()) {
    if (property.type === "SpreadElement") return false;

    if ((property.key.value ?? (!property.computed && property.key.name)) !== "port") continue;

    const port = constValue(context, property.value);

    return port?.type === "Literal" && Number.isInteger(port.value) && port.value > 0;
  }

  return false;
}

export const noFixedTestPort = testRule(
  "Listen on port 0 in tests and read the assigned port instead of reserving a fixed port.",
  (context, report) => ({
    CallExpression(node) {
      if (
        isGlobalMember(context, node.callee, "Bun", "serve") &&
        usesFixedPort(context, node.arguments[0])
      )
        report(node);
    },
  })
);
