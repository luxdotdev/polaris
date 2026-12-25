import { expect, test } from "bun:test";
import { join } from "node:path";
import { DomainEvent, VulnerabilityLocation, Worktree } from "@polaris/protocol";
import { Effect, Predicate } from "effect";
import { countOpen } from "../constellation/loop/check.ts";
import { loopedReview } from "../constellation/sweeps/loop.testing.ts";
import { ONE, TWO, sweepingEvents } from "../constellation/sweeps/testing.ts";
import { WS } from "../engine/constellation.testing.ts";
import { worktreeIdFor } from "../engine/decider.ts";
import { gitText } from "../git/git.ts";
import { commitAll, HEAVY_GIT_MS, write } from "../git/testing.ts";
import { listed } from "../store/vulnerabilities.ts";
import { VulnerabilityCommand } from "./commands.ts";
import { v } from "./decider.testing.ts";
import { log, sarif } from "./import/import.testing.ts";
import {
  atMedium,
  CODE,
  commit,
  count,
  found,
  foundByOtherPair,
  location,
  placed,
  registered,
  repo,
  run,
} from "./label.testing.ts";
import { unchangedCode } from "./preExisting.ts";
import { as, finish, start } from "./service.testing.ts";

const refound = (known: boolean) =>
  repo(async (root, outside, base) => {
    const cwd = join(outside, "worker");
    await gitText(root, ["worktree", "add", "--detach", cwd]);
    await run(
      Effect.gen(function* () {
        yield* registered(root, outside, cwd);
        yield* commit(placed(sweepingEvents(), cwd, base));
        yield* start(ONE);
        const before = yield* found(ONE, "values.ts", 5);
        expect(before.vulnerabilities.get(v(1))?.preExisting).toBe(true);
        yield* finish(ONE);

        yield* Effect.promise(async () => {
          write(cwd, "values.ts", `${CODE}export const added = 42;\n`);
          await commitAll(cwd, "Add a value");
        });
        yield* start(ONE);
        const after = yield* found(ONE, "values.ts", 17, known);

        expect(after.vulnerabilities.size).toBe(1);
        expect(after.vulnerabilities.get(v(1))?.preExisting).toBe(false);
        expect(countOpen(listed(after), atMedium).count).toBe(1);
      })
    );
  });

test(
  "V-74: a known record loses its label when found in changed lines",
  () => refound(true),
  HEAVY_GIT_MS
);

test(
  "V-74: a fingerprint match loses its label when found in changed lines",
  () => refound(false),
  HEAVY_GIT_MS
);

const importAt = (cwd: string, line: number) =>
  as(
    ONE,
    VulnerabilityCommand.Import({
      report: sarif(log([{ level: "error", path: "values.ts", line }]), `report-${line}`, cwd),
    })
  );

test(
  "V-74: a report credits the same record and clears its stale label",
  () =>
    repo(async (root, outside, base) => {
      const cwd = join(outside, "worker");
      await gitText(root, ["worktree", "add", "--detach", cwd]);
      await run(
        Effect.gen(function* () {
          yield* registered(root, outside, cwd);
          yield* commit(placed(sweepingEvents(), cwd, base));
          const before = yield* importAt(cwd, 5);
          expect(before.vulnerabilities.get(v(1))?.preExisting).toBe(true);

          yield* Effect.sync(() => write(cwd, "values.ts", `${CODE}export const added = 42;\n`));
          const after = yield* importAt(cwd, 17);
          expect(after.vulnerabilities.size).toBe(1);
          expect(after.vulnerabilities.get(v(1))?.preExisting).toBe(false);
        })
      );
    }),
  HEAVY_GIT_MS
);

test(
  "V-75: the Loop counts a Sweep restarted after abandonment between Rounds",
  () =>
    repo(async (root, outside) => {
      write(root, "values.ts", `${CODE}export const added = 42;\n`);
      const head = await commitAll(root, "Add a value");
      const cwd = join(outside, "worker");
      await gitText(root, ["worktree", "add", "--detach", cwd]);
      const { events, firstDispatch } = loopedReview(2);
      const advance = events.findIndex(Predicate.isTagged("LoopRoundStarted"));
      const placedEvents = placed(events, cwd, head);

      await run(
        Effect.gen(function* () {
          yield* registered(root, outside, cwd);
          yield* commit(placedEvents.slice(0, firstDispatch));
          yield* start(TWO);
          yield* commit(placedEvents.slice(firstDispatch, advance + 1));
          expect(yield* found(TWO, "values.ts", 17).pipe(Effect.flip)).toMatchObject({
            code: "E-SWEEP-ABANDONED",
          });
          yield* start(TWO);
          const restarted = yield* found(TWO, "values.ts", 17);

          expect({
            count: (yield* count)?.count,
            labelled: restarted.vulnerabilities.get(v(1))?.preExisting === true,
          }).toEqual({ count: 1, labelled: false });
        })
      );
    }),
  HEAVY_GIT_MS
);

test(
  "V-76: changed code makes an unchanged location ambiguous, and past EOF never earns a label",
  () =>
    repo(async (root, _outside, base) => {
      const sink = [location("values.ts", 5)];
      const outOfBounds = [location("consumer.ts", 50)];
      const initial = await Effect.runPromise(unchangedCode(root, base, [...sink, ...outOfBounds]));
      expect(initial?.(sink)).toBe(true);
      expect(initial?.(outOfBounds)).toBe(false);
      write(
        root,
        "consumer.ts",
        "import { value5 } from './values';\nexport const enabled = value5;\n"
      );
      await commitAll(root, "Use an existing value in a new entry point");

      const classify = await Effect.runPromise(
        unchangedCode(root, base, [...sink, ...outOfBounds])
      );

      expect([classify?.(sink) === true, classify?.(outOfBounds) === true]).toEqual([false, false]);
    }),
  HEAVY_GIT_MS
);

test(
  "an edited call through an existing import counts findings anywhere in the target file",
  () =>
    repo(async (root) => {
      write(
        root,
        "sink.ts",
        "export const amount = (n: number) => n;\nexport const other = () => 0;\n"
      );

      const caller =
        "import { amount as read } from './sink';\nexport const result = read(\n  1\n);\n";

      write(root, "consumer.ts", caller);
      const base = await commitAll(root, "Set up shared functions");
      write(root, "consumer.ts", caller.replace("  1", "  2"));
      const reached = [location("sink.ts", 1)];
      const adjacent = [location("sink.ts", 2)];

      const classify = await Effect.runPromise(
        unchangedCode(root, base, [...reached, ...adjacent])
      );

      expect([classify?.(reached), classify?.(adjacent)]).toEqual([false, false]);
    }),
  HEAVY_GIT_MS
);

test(
  "V-76: changing only a multiline import source counts the newly reached export",
  () =>
    repo(async (root, outside) => {
      const caller =
        "import {\n  value5 as read\n} from './values';\nexport const result = read();\n";

      write(root, "values.ts", CODE.replace("value5 = 4", "value5 = () => 4"));
      write(root, "alternate.ts", "export const value5 = () => 100;\n");
      write(root, "consumer.ts", caller);
      const base = await commitAll(root, "Set up alternate value sources");
      write(root, "consumer.ts", caller.replace("'./values'", "'./alternate'"));
      const head = await commitAll(root, "Switch the source of the existing binding");
      const { events, firstDispatch } = loopedReview(2, { head });

      await run(
        Effect.gen(function* () {
          yield* registered(root, outside, root);
          yield* commit(placed(events.slice(0, firstDispatch), root, head, base));
          yield* start(TWO);
          yield* found(TWO, "values.ts", 5);
          const result = yield* found(TWO, "alternate.ts", 1);
          yield* foundByOtherPair(["values.ts", 5]);

          expect({
            oldSourceLabelled: result.vulnerabilities.get(v(1))?.preExisting === true,
            newSourceLabelled: result.vulnerabilities.get(v(2))?.preExisting === true,
            count: (yield* count)?.count,
          }).toEqual({ oldSourceLabelled: true, newSourceLabelled: false, count: 1 });
        })
      );
    }),
  HEAVY_GIT_MS
);

const expectReachCount = async (
  root: string,
  outside: string,
  base: string,
  head: string,
  first: string,
  affected: string,
  firstLabel = true
) => {
  const { events, firstDispatch } = loopedReview(2, { head });

  await run(
    Effect.gen(function* () {
      yield* registered(root, outside, root);
      yield* commit(placed(events.slice(0, firstDispatch), root, head, base));
      yield* start(TWO);
      yield* found(TWO, first, 1);
      const result = yield* found(TWO, affected, 1);
      yield* foundByOtherPair([first, 1], [affected, 1]);

      expect({
        firstLabel: result.vulnerabilities.get(v(1))?.preExisting === true,
        affectedLabel: result.vulnerabilities.get(v(2))?.preExisting === true,
        count: (yield* count)?.count,
      }).toEqual({ firstLabel, affectedLabel: false, count: firstLabel ? 1 : 2 });
    })
  );
};

test.each([
  [
    "shorthand",
    "import { read } from './provider';\nexport const result = {};\n",
    "import { read } from './provider';\nexport const result = { read };\n",
  ],
  [
    "multiline constructor",
    "import { Reader } from './provider';\nexport const result = new Reader(\n  1\n);\n",
    "import { Reader } from './provider';\nexport const result = new Reader(\n  2\n);\n",
  ],
  [
    "import-equals",
    "import provider = require('./provider');\nexport const result = 0;\n",
    "import provider = require('./provider');\nexport const result = provider.read();\n",
  ],
  [
    "an unchanged import with an edit elsewhere in its caller",
    "import { read } from './provider';\nexport const result = read();\nexport const enabled = false;\n",
    "import { read } from './provider';\nexport const result = read();\nexport const enabled = true;\n",
  ],
  ["export-from", "export const result = 0;\n", "export { read } from './provider';\n"],
  ["require call", "export const result = 0;\n", "export const result = require('./provider');\n"],
  [
    "literal dynamic import",
    "export const result = 0;\n",
    "export const result = import('./provider');\n",
  ],
])(
  "V-76: file-level reach covers %s without depending on a changed binding or use",
  (_form, before, after) =>
    repo(async (root, outside) => {
      write(
        root,
        "provider.ts",
        "export class Reader { constructor(readonly size: number) {} }\nexport const read = () => 42;\n"
      );
      write(root, "consumer.ts", before);
      const base = await commitAll(root, "Set up the existing provider and caller");
      write(root, "consumer.ts", after);
      const head = await commitAll(root, "Edit the caller");

      await expectReachCount(root, outside, base, head, "values.ts", "provider.ts");
    }),
  HEAVY_GIT_MS
);

test.each(["(require)('./provider')", "module.require('./provider')", "'./provider'"])(
  "V-76: relative string candidate %s reaches only its target file",
  (expression) =>
    repo(async (root, outside) => {
      write(root, "provider.ts", "export const value = 42;\n");
      const base = await commitAll(root, "Add an existing provider");
      write(root, "consumer.ts", `export const result = ${expression};\n`);
      const head = await commitAll(root, "Add a relative string candidate");

      await expectReachCount(root, outside, base, head, "values.ts", "provider.ts");
    }),
  HEAVY_GIT_MS
);

test(
  "V-76: a relative template prefix is uncertain even outside a recognized loader",
  () =>
    repo(async (root, outside, base) => {
      write(root, "consumer.ts", "export const candidate = `./${'values'}`;\n");
      const head = await commitAll(root, "Add a relative template candidate");

      await expectReachCount(root, outside, base, head, "README.md", "values.ts", false);
    }),
  HEAVY_GIT_MS
);

test.each(["--skip-worktree", "--assume-unchanged"])(
  "V-76: a caller hidden by %s reaches its unchanged target without hiding unrelated files",
  (flag) =>
    repo(async (root, outside) => {
      write(root, "provider.ts", "export const value = 42;\n");
      const base = await commitAll(root, "Add an existing provider");
      write(root, "banner.ts", "export const title = 'Example';\n");
      const head = await commitAll(root, "Add an unrelated banner");
      await gitText(root, ["update-index", flag, "--", "consumer.ts"]);
      write(
        root,
        "consumer.ts",
        "import { value } from './provider';\nexport const result = value;\n"
      );
      expect(await gitText(root, ["diff", "--name-only", base, "--", "consumer.ts"])).toBe("");

      await expectReachCount(root, outside, base, head, "values.ts", "provider.ts");
    }),
  HEAVY_GIT_MS
);

test.each([
  [
    "caller",
    "consumer.ts",
    "import { value1 } from './values';\nexport const enabled = value1;\n",
    "import { value } from './provider';\nexport const enabled = value;\n",
    "values.ts",
    true,
  ],
  [
    "cited file",
    "provider.ts",
    "export const value = 1;\n",
    "export const value = 2;\n",
    "values.ts",
    true,
  ],
  [
    "unreadable caller",
    "consumer.ts",
    "export const enabled = false;\n",
    "binary\0caller\n",
    "README.md",
    false,
  ],
])(
  "V-76: a committed %s restored to its base in the checkout still counts",
  (_case, path, before, after, first, firstLabel) =>
    repo(async (root, outside) => {
      write(root, "provider.ts", "export const value = 1;\n");
      write(root, path, before);
      const base = await commitAll(root, "Set up the value provider");
      write(root, path, after);
      const head = await commitAll(root, "Change the reviewed source");
      write(root, path, before);
      expect(await gitText(root, ["diff", "--name-only", base, "--", path])).toBe("");

      await expectReachCount(root, outside, base, head, first, "provider.ts", firstLabel);
    }),
  HEAVY_GIT_MS
);

test(
  "V-76: distinct committed and working-tree caller versions both contribute reach",
  () =>
    repo(async (root) => {
      write(root, "first.ts", "export const value = 1;\n");
      write(root, "second.ts", "export const value = 2;\n");
      const base = await commitAll(root, "Set up two value providers");
      write(root, "consumer.ts", "export { value } from './first';\n");
      await commitAll(root, "Use the first provider in the reviewed commit");
      write(root, "consumer.ts", "export { value } from './second';\n");
      const cites = [location("first.ts", 1), location("second.ts", 1), location("values.ts", 1)];
      const classify = await Effect.runPromise(unchangedCode(root, base, cites));

      expect(cites.map((cite) => classify?.([cite]))).toEqual([false, false, true]);
    }),
  HEAVY_GIT_MS
);

test.each([
  ["js", "ts"],
  ["js", "tsx"],
  ["mjs", "mts"],
  ["cjs", "cts"],
])(
  "V-76: emitted extension .%s reaches the tracked .%s export",
  (emitted, source) =>
    repo(async (root, outside) => {
      const target = `provider.${source}`;

      write(root, target, "export const read = () => 42;\n");
      const base = await commitAll(root, "Add an existing value provider");
      write(
        root,
        "consumer.ts",
        `import { read } from './provider.${emitted}';\nexport const result = read();\n`
      );
      const head = await commitAll(root, "Read the value through its emitted extension");

      await expectReachCount(root, outside, base, head, "values.ts", target);
    }),
  HEAVY_GIT_MS
);

test.each(["./not-found", "./provider.custom"])(
  "V-76: an unresolvable relative import %s cannot prove unchanged reach",
  (specifier) =>
    repo(async (root, outside, base) => {
      write(
        root,
        "consumer.ts",
        `import { read } from '${specifier}';\nexport const result = read();\n`
      );
      const head = await commitAll(root, "Use an unresolved local value provider");

      await expectReachCount(root, outside, base, head, "README.md", "values.ts", false);
    }),
  HEAVY_GIT_MS
);

test(
  "V-76: an uncertain import in a reached module withholds attribution for unrelated modules",
  () =>
    repo(async (root, outside) => {
      write(
        root,
        "provider.ts",
        "import { read } from './not-found';\nexport const total = () => read();\n"
      );
      const base = await commitAll(root, "Set up the value provider");
      write(
        root,
        "consumer.ts",
        "import { total } from './provider';\nexport const result = total();\n"
      );
      const head = await commitAll(root, "Call the provider");

      await expectReachCount(root, outside, base, head, "values.ts", "provider.ts", false);
    }),
  HEAVY_GIT_MS
);

test(
  "V-76: competing relative targets withhold attribution only for the affected modules",
  () =>
    repo(async (root) => {
      const provider = "export const read = () => 42;\nexport const separate = () => 0;\n";

      write(root, "provider.js", provider);
      write(root, "provider.ts", provider);
      const base = await commitAll(root, "Set up two matching providers");
      write(
        root,
        "consumer.ts",
        "import { read } from './provider.js';\nexport const result = read();\n"
      );

      const citations = [
        location("provider.js", 2),
        location("provider.ts", 2),
        location("values.ts", 1),
      ];

      const classify = await Effect.runPromise(unchangedCode(root, base, citations));

      expect(citations.map((citation) => classify?.([citation]))).toEqual([false, false, true]);
    }),
  HEAVY_GIT_MS
);

test(
  "V-76: importing an export list alias reaches the whole file",
  () =>
    repo(async (root) => {
      write(
        root,
        "sink.ts",
        "const amount = 1;\nexport { amount as total };\nexport const other = 0;\n"
      );
      const base = await commitAll(root, "Record existing exported values");

      write(root, "consumer.ts", "import { total } from './sink';\nexport const result = total;\n");
      const reached = [location("sink.ts", 1)];
      const other = [location("sink.ts", 3)];
      const classify = await Effect.runPromise(unchangedCode(root, base, [...reached, ...other]));

      expect([classify?.(reached), classify?.(other)]).toEqual([false, false]);
    }),
  HEAVY_GIT_MS
);

test(
  "V-76: a reached file counts even if its re-export cannot be analyzed",
  () =>
    repo(async (root) => {
      write(root, "sink.ts", "export { missing } from './other';\nexport const amount = 1;\n");
      const base = await commitAll(root, "Record existing modules");

      write(
        root,
        "consumer.ts",
        "import { missing } from './sink';\nexport const result = missing;\n"
      );
      const uncertain = [location("sink.ts", 2)];
      const other = [location("values.ts", 5)];
      const classify = await Effect.runPromise(unchangedCode(root, base, [...uncertain, ...other]));

      expect([classify?.(uncertain), classify?.(other)]).toEqual([false, false]);
    }),
  HEAVY_GIT_MS
);

test(
  "V-76: a reach scan that cannot cover all changed callers is not proof of absence",
  () =>
    repo(async (root, outside, base) => {
      for (let i = 0; i < 48; i += 1) write(root, `a${i}.ts`, `export const value = ${i};\n`);
      write(root, "z.ts", "import { value5 } from './values';\nexport const result = value5;\n");
      const head = await commitAll(root, "Add callers beyond the reach budget");

      const uncertain = [location("values.ts", 5)];
      const unrelated = [location("README.md", 1)];

      const classify = await Effect.runPromise(
        unchangedCode(root, base, [...uncertain, ...unrelated])
      );

      expect([classify?.(uncertain), classify?.(unrelated)]).toEqual([false, false]);
      const { events, firstDispatch } = loopedReview(2, { head });

      await run(
        Effect.gen(function* () {
          yield* registered(root, outside, root);
          yield* commit(placed(events.slice(0, firstDispatch), root, head, base));
          yield* start(TWO);
          yield* found(TWO, "values.ts", 5);
          const result = yield* found(TWO, "README.md", 1);

          expect(result.vulnerabilities.get(v(1))?.preExisting).not.toBe(true);
          expect(result.vulnerabilities.get(v(2))?.preExisting).not.toBe(true);
          expect((yield* count)?.count).toBe(2);
        })
      );
    }),
  HEAVY_GIT_MS
);

test(
  "V-76: an unreadable changed source cannot verify reach for any Code location",
  () =>
    repo(async (root, _outside, base) => {
      write(root, "consumer.ts", "unreadable\0source\n");
      const uncertain = [location("values.ts", 5)];
      const unrelated = [location("README.md", 1)];

      const classify = await Effect.runPromise(
        unchangedCode(root, base, [...uncertain, ...unrelated])
      );

      expect([classify?.(uncertain), classify?.(unrelated)]).toEqual([false, false]);
    }),
  HEAVY_GIT_MS
);

test(
  "an edit elsewhere in the cited file makes the adjacent line count",
  () =>
    repo(async (root, _outside, base) => {
      write(root, "values.ts", CODE.replace("value5 = 4", "value5 = 55"));
      const edited = [location("values.ts", 5)];
      const adjacent = [location("values.ts", 4)];
      const whole = [VulnerabilityLocation.cases.Code.make({ path: "values.ts", lines: null })];

      const classify = await Effect.runPromise(
        unchangedCode(root, base, [...edited, ...adjacent, ...whole])
      );

      expect([classify?.(edited), classify?.(adjacent), classify?.(whole)]).toEqual([
        false,
        false,
        false,
      ]);
    }),
  HEAVY_GIT_MS
);

test(
  "V-76: a Loop created after the reviewed commit counts its findings without a known change base",
  () =>
    repo(async (root, outside) => {
      write(root, "values.ts", `${CODE}export const added = 42;\n`);
      const head = await commitAll(root, "Add a value before planning");
      const cwd = join(outside, "worker");
      await gitText(root, ["worktree", "add", "--detach", cwd]);
      const { events, firstDispatch } = loopedReview(2);

      await run(
        Effect.gen(function* () {
          yield* registered(root, outside, cwd);
          yield* commit(placed(events.slice(0, firstDispatch), cwd, head));
          yield* start(TWO);
          const recorded = yield* found(TWO, "values.ts", 17);
          expect({
            count: (yield* count)?.count,
            labelled: recorded.vulnerabilities.get(v(1))?.preExisting === true,
          }).toEqual({ count: 1, labelled: false });
        })
      );
    }),
  HEAVY_GIT_MS
);

test(
  "V-79: a standalone Worktree's first reflog entry is not a review base",
  () =>
    repo(async (root, outside) => {
      write(root, "values.ts", `${CODE}export const added = 42;\n`);
      await commitAll(root, "Add a value before creating the Worktree");
      const cwd = join(outside, "worker");
      await gitText(root, ["worktree", "add", "--detach", cwd]);

      await run(
        Effect.gen(function* () {
          yield* registered(root, outside, cwd);
          yield* start(ONE);
          const recorded = yield* found(ONE, "values.ts", 17);

          expect(recorded.vulnerabilities.get(v(1))?.preExisting).not.toBe(true);
        })
      );
    }),
  HEAVY_GIT_MS
);

test(
  "the same changed Worktree keeps one untouched finding labelled while the changed finding counts",
  () =>
    repo(async (root, outside) => {
      write(root, "banner.ts", "export const title = 'Example';\n");
      const changeBase = await commitAll(root, "Add an unrelated banner");
      write(root, "consumer.ts", "export const enabled = true;\n");
      const head = await commitAll(root, "Enable the new behavior");
      const cwd = join(outside, "worker");
      await gitText(root, ["worktree", "add", "--detach", cwd]);
      write(cwd, "banner.ts", "export const title = 'Draft';\n");
      const id = worktreeIdFor(cwd);
      const { events, firstDispatch } = loopedReview(2, { head });
      const running = placed(events.slice(0, firstDispatch), cwd, head, changeBase);

      const detected = DomainEvent.cases.WorktreeDetected.make({
        worktree: new Worktree({
          id,
          workspaceId: WS,
          path: cwd,
          branch: null,
          head,
          createdBySessionId: null,
          isMain: false,
        }),
      });

      await run(
        Effect.gen(function* () {
          yield* registered(root, outside, cwd);
          yield* commit([detected, ...running]);
          yield* start(TWO);
          yield* found(TWO, "values.ts", 5);
          const after = yield* found(TWO, "consumer.ts", 1);
          yield* foundByOtherPair(["values.ts", 5]);

          expect([...after.vulnerabilities].map(([id, v]) => [id, v.preExisting === true])).toEqual(
            [
              [v(1), true],
              [v(2), false],
            ]
          );
          expect(yield* count).toMatchObject({
            count: 1,
            remaining: [{ id: v(1), severity: "high", preExisting: true, agreedBy: "session" }],
          });

          yield* Effect.sync(() =>
            write(cwd, "values.ts", CODE.replace("value5 = 4", "value5 = 55"))
          );
          expect((yield* count)?.count).toBe(2);

          yield* Effect.sync(() => write(cwd, "values.ts", CODE));
          expect((yield* count)?.count).toBe(1);
          yield* commit([
            DomainEvent.cases.WorktreeRemoved.make({ workspaceId: WS, worktreeId: id }),
            detected,
          ]);
          expect((yield* count)?.count).toBe(2);
        })
      );
    }),
  HEAVY_GIT_MS
);

test(
  "V-79: a tracked path with an index visibility flag cannot establish attribution",
  () =>
    repo(async (root, _outside, base) => {
      const flagged = [location("consumer.ts", 1)];
      const other = [location("values.ts", 5)];
      await gitText(root, ["update-index", "--assume-unchanged", "consumer.ts"]);
      write(root, "consumer.ts", "export const enabled = true;\n");
      const classify = await Effect.runPromise(unchangedCode(root, base, [...flagged, ...other]));

      expect(classify?.(flagged)).not.toBe(true);
      expect(classify?.(other)).toBe(true);
    }),
  HEAVY_GIT_MS
);

test(
  "ENG-1806: a labelled record counts until another session finds it in the same Round",
  () =>
    repo(async (root, outside, base) => {
      write(root, "banner.ts", "export const title = 'Example';\n");
      const head = await commitAll(root, "Add an unrelated banner");
      const { events, firstDispatch } = loopedReview(2, { head });

      await run(
        Effect.gen(function* () {
          yield* registered(root, outside, root);
          yield* commit(placed(events.slice(0, firstDispatch), root, head, base));
          yield* start(TWO);
          const alone = yield* found(TWO, "values.ts", 5);

          expect(alone.vulnerabilities.get(v(1))?.preExisting).toBe(true);
          expect(yield* count).toMatchObject({
            count: 1,
            remaining: [{ id: v(1), preExisting: true, agreedBy: null }],
          });

          yield* foundByOtherPair(["values.ts", 5]);
          expect(yield* count).toMatchObject({
            count: 0,
            remaining: [{ id: v(1), preExisting: true, agreedBy: "session" }],
          });
        })
      );
    }),
  HEAVY_GIT_MS
);
