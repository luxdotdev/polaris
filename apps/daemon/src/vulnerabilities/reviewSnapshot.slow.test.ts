import { expect, test } from "bun:test";
import { symlinkSync } from "node:fs";
import { join } from "node:path";
import { Effect } from "effect";
import { loopedReview } from "../constellation/sweeps/loop.testing.ts";
import { TWO } from "../constellation/sweeps/testing.ts";
import { gitText } from "../git/git.ts";
import { commitAll, HEAVY_GIT_MS, write } from "../git/testing.ts";
import { v } from "./decider.testing.ts";
import {
  commit,
  count,
  found,
  foundByOtherPair,
  placed,
  registered,
  repo,
  run,
} from "./label.testing.ts";
import { start } from "./service.testing.ts";

const startReview = Effect.fnUntraced(function* (
  root: string,
  outside: string,
  base: string,
  head: string
) {
  const { events, firstDispatch } = loopedReview(2, { head });

  yield* registered(root, outside, root);
  yield* commit(placed(events.slice(0, firstDispatch), root, head, base));
  yield* start(TWO);
});

test(
  "V-76: a sibling history cannot exempt a finding verified on the accepted review commit",
  () =>
    repo(async (root, outside, base) => {
      write(root, "settings.ts", "export const limit = 12;\n");
      const accepted = await commitAll(root, "Update the reviewed settings");

      await run(
        Effect.gen(function* () {
          yield* startReview(root, outside, base, accepted);
          const before = yield* found(TWO, "values.ts", 1);
          expect(before.vulnerabilities.get(v(1))?.preExisting).toBe(true);
          yield* foundByOtherPair(["values.ts", 1]);
          expect((yield* count)?.count).toBe(0);

          yield* Effect.promise(async () => {
            await gitText(root, ["switch", "--detach", base]);
            write(root, "settings.ts", "export const limit = 24;\n");
            await commitAll(root, "Update settings independently");
          });
          expect((yield* count)?.count).toBe(1);
        })
      );
    }),
  HEAVY_GIT_MS
);

test(
  "V-76: a descendant of the accepted review commit retains reach of its restored caller",
  () =>
    repo(async (root, outside, base) => {
      write(root, "consumer.ts", "export { value1 } from './values';\n");
      const accepted = await commitAll(root, "Use an existing value in the reviewed change");
      write(root, "consumer.ts", "export const enabled = false;\n");
      await commitAll(root, "Restore the caller in a later commit");

      await run(
        Effect.gen(function* () {
          yield* startReview(root, outside, base, accepted);
          yield* found(TWO, "README.md", 1);
          yield* found(TWO, "values.ts", 1);
          yield* foundByOtherPair(["README.md", 1], ["values.ts", 1]);
          expect(yield* count).toMatchObject({
            count: 1,
            remaining: [{ id: v(1), preExisting: true }],
          });
        })
      );
    }),
  HEAVY_GIT_MS
);

test.skipIf(process.platform === "win32").each([
  ["file alias", "alias.ts", "values.ts", "./alias.ts"],
  ["directory alias", "alias", "modules", "./alias/values"],
  ["directory alias before a parent segment", "alias", "modules/nested", "./alias/../values"],
])(
  "V-76: a tracked symlink %s makes relative reach uncertain",
  (_form, alias, target, specifier) =>
    repo(async (root, outside) => {
      const cited = target === "values.ts" ? target : "modules/values.ts";
      write(root, cited, "export const value = 1;\n");
      write(root, "modules/nested/marker.txt", "Directory marker\n");
      write(root, "values.ts", "export const value = 2;\n");
      symlinkSync(target, join(root, alias));
      const base = await commitAll(root, "Add an existing value provider and alias");
      write(root, "consumer.ts", `export { value } from '${specifier}';\n`);
      const head = await commitAll(root, "Reference the provider through its alias");

      await run(
        Effect.gen(function* () {
          yield* startReview(root, outside, base, head);
          yield* found(TWO, "README.md", 1);
          const result = yield* found(TWO, cited, 1);
          expect({
            inherited: result.vulnerabilities.get(v(1))?.preExisting === true,
            count: (yield* count)?.count,
          }).toEqual({ inherited: false, count: 2 });
        })
      );
    }),
  HEAVY_GIT_MS
);
