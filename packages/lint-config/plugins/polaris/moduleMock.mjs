// polaris/no-module-mock: Bun's `mock.module` replaces a module for every file after it.
// See packages/lint-config/README.md.

import { importOf, isBunImport, isGlobal, propertyOf } from "./testAst.mjs";

const MESSAGE =
  "`mock.module` stays mocked for every test file that runs after this one in the process. " +
  "Replace the dependency through a real seam: a Layer, a parameter or a fake at the boundary.";

/** `mock` from bun:test under any name, the global, or `namespace.mock`. */
function isBunMock(context, node) {
  if (node.type === "Identifier") {
    return isBunImport(context, node, "mock") || isGlobal(context, node, "mock");
  }

  if (propertyOf(node) !== "mock") return false;

  const binding = importOf(context, node.object);

  return binding?.from === "bun:test" && binding.name === "ImportNamespaceSpecifier";
}

export const noModuleMock = {
  meta: {
    type: "problem",
    docs: { description: "Disallow Bun's `mock.module`, whose mocks leak between test files." },
  },
  create(context) {
    return {
      CallExpression(node) {
        const { callee } = node;

        if (propertyOf(callee) === "module" && isBunMock(context, callee.object)) {
          context.report({ node, message: MESSAGE });
        }
      },
    };
  },
};
