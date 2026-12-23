const TEST_FILES = /\.(test|testing|tear)\.[cm]?[jt]sx?$|(^|\/)testing(\.[cm]?[jt]sx?$|\/)/;

export const isTestFile = (path) => TEST_FILES.test(path.replaceAll("\\", "/"));

export function propertyOf(node) {
  if (node?.type !== "MemberExpression") return undefined;

  return node.computed ? stringLiteral(node.property) : node.property.name;
}

export const stringLiteral = (node) =>
  node?.type === "Literal" && /^["']/.test(node.raw) ? node.value : undefined;

export function definitionOf(context, node) {
  if (node?.type !== "Identifier") return undefined;

  for (let scope = context.sourceCode.getScope(node); scope; scope = scope.upper) {
    const binding = scope.set.get(node.name);

    if (binding) return binding.defs[0];
  }

  return undefined;
}

export const isGlobal = (context, node, name) =>
  node?.type === "Identifier" && node.name === name && !definitionOf(context, node);

export function isGlobalMember(context, node, object, property) {
  return propertyOf(node) === property && isGlobal(context, node.object, object);
}

export function importOf(context, node) {
  const definition = definitionOf(context, node);

  if (definition?.type !== "ImportBinding") return undefined;

  return {
    from: definition.parent.source.value,
    name: definition.node.imported?.name ?? definition.node.type,
  };
}

export const isBunImport = (context, node, name) => {
  const binding = importOf(context, node);

  return binding?.from === "bun:test" && binding.name === name;
};

export function constValue(context, node, depth = 0) {
  if (depth > 4 || node?.type !== "Identifier") return node;

  const definition = definitionOf(context, node);

  if (definition?.type !== "Variable" || definition.parent.kind !== "const") return node;

  const { id, init } = definition.node;

  return id.type === "Identifier" && init ? constValue(context, init, depth + 1) : node;
}

export function testRule(message, listeners) {
  return {
    meta: { type: "problem", docs: { description: message } },
    create(context) {
      if (!isTestFile(context.filename)) return {};

      return listeners(context, (node) => context.report({ node, message }));
    },
  };
}
