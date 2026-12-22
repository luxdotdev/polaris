import { expect, test } from "bun:test";
import { join } from "node:path";
import { Schema } from "effect";

const RENDERER = join(import.meta.dir, "..");

// A process of its own: here another file may have loaded the slots already, which hides a cycle.
const PROBE = `
  await import(${JSON.stringify(join(RENDERER, "test/dom.testing.ts"))});
  // A feature first, as App.tsx loads them: it imports the slots back before it has finished loading.
  await import(${JSON.stringify(join(RENDERER, "features/session/index.ts"))});
  const { slots } = await import(${JSON.stringify(join(RENDERER, "app/slots.tsx"))});
  console.log(JSON.stringify(Object.entries(slots).map(([name, filler]) => [name, filler !== undefined])));
  process.exit(0);
`;

const decodeSlots = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Array(Schema.Tuple([Schema.String, Schema.Boolean])))
);

test("every slot is filled whichever feature loads first", () => {
  const probe = Bun.spawnSync([process.execPath, "-e", PROBE], { cwd: join(RENDERER, "../..") });

  expect(probe.stderr.toString()).toBe("");
  const slots = decodeSlots(probe.stdout.toString());

  expect(slots.length).toBeGreaterThan(0);
  expect(slots.filter(([, filled]) => !filled)).toEqual([]);
}, 60_000);
