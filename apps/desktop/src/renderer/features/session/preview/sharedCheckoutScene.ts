/**
 * Two Agent Sessions at work in one checkout (ADR 0153): the shown one's Changes tab, with a file
 * both changed and the files that aren't its own. `shared-checkout-older` is the same Turn as a
 * Daemon without attribution answers it: everything that changed.
 */
import {
  type ChangedBy,
  type DiffFile,
  type OtherChanges,
  SessionId,
  TurnItem,
} from "@polaris/protocol";
import type { SessionModel } from "../../../store/sessionModel.ts";
import { PATCH } from "./fixtureData.ts";
import { model, session, turn, view } from "./fixtures.ts";
import { sitePatch } from "./siteScene.ts";

const I = TurnItem.cases;

const pruning = (id: string) => (): SessionModel => {
  const s = session(id, { title: "Prune the pears", state: "idle" });

  return model({
    session: s,
    turns: [
      view(
        turn(s.id, 0, "Prune the pears in winter, and skip the young trees.", "completed", [], {
          startedAt: new Date(Date.now() - 240_000).toISOString(),
          endedAt: new Date(Date.now() - 60_000).toISOString(),
        }),
        [
          I.FileChange.make({
            id: "f1",
            changes: [
              { path: "src/orchard/pears.ts", kind: "modify" },
              { path: "src/orchard/schedule.ts", kind: "modify" },
            ],
            status: "completed",
          }),
          I.AssistantMessage.make({
            id: "m1",
            text: "Pears are pruned in January now, and trees under three years old are left alone.",
          }),
        ]
      ),
    ],
  });
};

export const SHARED_CHECKOUT = {
  "shared-checkout": pruning("s-pears"),
  "shared-checkout-older": pruning("s-pears-older"),
} as const;

export const SHARED_CHECKOUT_SCENES = ["shared-checkout", "shared-checkout-older"] as const;

const PEARS = `diff --git a/src/orchard/pears.ts b/src/orchard/pears.ts
--- a/src/orchard/pears.ts
+++ b/src/orchard/pears.ts
@@ -4,6 +4,7 @@ import { prune } from "./prune.ts";
 export const prunePears = (trees: ReadonlyArray<Tree>) =>
   trees
-    .filter((tree) => tree.kind === "pear")
+    .filter((tree) => tree.kind === "pear" && tree.age >= YOUNG)
+    .toSorted((a, b) => b.age - a.age)
     .map((tree) => prune(tree, { crown: 0.2 }));
 
 export const PEAR_ROWS = 12;
`;

const SCHEDULE = `diff --git a/src/orchard/schedule.ts b/src/orchard/schedule.ts
--- a/src/orchard/schedule.ts
+++ b/src/orchard/schedule.ts
@@ -1,5 +1,5 @@
 export const schedule = {
-  pears: { prune: "march" },
-  plums: { water: "weekly" },
+  pears: { prune: "january" },
+  plums: { water: "daily", until: "september" },
   apples: { prune: "february" },
 };
`;

const PLUMS = `diff --git a/src/orchard/plums.ts b/src/orchard/plums.ts
--- a/src/orchard/plums.ts
+++ b/src/orchard/plums.ts
@@ -2,4 +2,5 @@ import { water } from "./water.ts";
 export const waterPlums = (trees: ReadonlyArray<Tree>) =>
   trees
     .filter((tree) => tree.kind === "plum")
-    .map((tree) => water(tree, { litres: 20 }));
+    .filter((tree) => tree.soil < DRY)
+    .map((tree) => water(tree, { litres: 35 }));
diff --git a/src/orchard/plums.test.ts b/src/orchard/plums.test.ts
new file mode 100644
--- /dev/null
+++ b/src/orchard/plums.test.ts
@@ -0,0 +1,3 @@
+test("dry plums get water", () => {
+  expect(waterPlums([plum({ soil: 0.1 })])).toHaveLength(1);
+});
diff --git a/dist/orchard.js b/dist/orchard.js
new file mode 100644
--- /dev/null
+++ b/dist/orchard.js
@@ -0,0 +1 @@
+export*from"./chunk-a1.js";
`;

const water: ChangedBy = { sessionId: SessionId.make("s-plums"), title: "Water the plums" };

const otherChanges: OtherChanges = {
  files: [
    { path: "dist/orchard.js", status: "added", by: [] },
    { path: "src/orchard/plums.test.ts", status: "added", by: [water] },
    { path: "src/orchard/plums.ts", status: "modified", by: [water] },
  ],
  more: 0,
};

const both: DiffFile = {
  path: "src/orchard/schedule.ts",
  oldPath: null,
  status: "modified",
  offset: PEARS.length,
  length: SCHEDULE.length,
  additions: 2,
  deletions: 2,
  binary: false,
  generated: null,
  alsoChangedBy: [water],
};

const encode = (patch: string) => new TextEncoder().encode(patch);

/** The scene's `git.diff`: a shared checkout's, a site scene's, else the planning session's. */
export const sceneDiff = (scene: string) => {
  if (scene === "shared-checkout")
    return { bytes: encode(PEARS + SCHEDULE), files: 2, fileIndex: [both], otherChanges };

  if (scene === "shared-checkout-older")
    return { bytes: encode(PEARS + SCHEDULE + PLUMS), files: 5, fileIndex: [] };

  return { bytes: encode(sitePatch(scene) ?? PATCH), files: 3 };
};
