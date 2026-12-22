import { isGlobal, isGlobalMember, propertyOf, stringLiteral, testRule } from "./testAst.mjs";

function targetOf(context, node) {
  if (isGlobal(context, node, "globalThis")) return "globalThis";

  if (isGlobalMember(context, node, "process", "env")) return "process.env";

  if (propertyOf(node) === "prototype" && node.object.type === "Identifier") {
    return `${node.object.name}.prototype`;
  }

  return undefined;
}

function isMutation(node) {
  const parent = node.parent;

  return (
    (parent?.type === "AssignmentExpression" && parent.left === node) ||
    (parent?.type === "UnaryExpression" && parent.operator === "delete") ||
    parent?.type === "UpdateExpression"
  );
}

function descriptorAccess(context, node) {
  if (node.parent?.type !== "CallExpression" || node.parent.arguments[0] !== node) return undefined;

  const { callee, arguments: args } = node.parent;
  const key = stringLiteral(args[1]);

  if (key === undefined) return undefined;

  if (isGlobalMember(context, callee, "Object", "defineProperty")) return { key, write: true };

  if (isGlobalMember(context, callee, "Object", "getOwnPropertyDescriptor"))
    return { key, write: false };

  return undefined;
}

function trackTarget(context, node, target, opaque, seen) {
  const parent = node.parent;
  const member = parent?.object === node ? propertyOf(parent) : undefined;

  const access =
    member === undefined
      ? descriptorAccess(context, node)
      : { key: member, write: isMutation(parent) };

  if (!access) {
    opaque.add(target);

    return;
  }

  const id = `${target}:${access.key}`;
  const hits = seen.get(id) ?? [];

  hits.push({ node: parent, target, write: access.write });
  seen.set(id, hits);
}

function unpairedMutation(env) {
  return testRule(
    env
      ? "Save the original environment value and restore it in finally or test teardown."
      : "Save the property descriptor and restore it in finally or test teardown.",
    (context, report) => {
      const opaque = new Set();
      const seen = new Map();

      const check = (node) => {
        const target = targetOf(context, node);

        if (target && (target === "process.env") === env)
          trackTarget(context, node, target, opaque, seen);
      };

      return {
        Identifier: check,
        MemberExpression: check,
        "Program:exit"() {
          for (const [hit, ...rest] of seen.values()) {
            if (hit.write && rest.length === 0 && !opaque.has(hit.target)) report(hit.node);
          }
        },
      };
    }
  );
}

export const noUnpairedTestEnvMutation = unpairedMutation(true);

export const noUnpairedTestGlobalMutation = unpairedMutation(false);
