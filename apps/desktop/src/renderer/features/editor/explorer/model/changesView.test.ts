import { forEveryCombination } from "@polaris/view-state/testing";
import { expect, test } from "bun:test";
import type { GitFacts } from "../data/store.ts";
import { noMarks } from "./git.ts";
import { ChangesView, changesViewOf } from "./changesView.ts";

const FACTS: GitFacts = {
  toplevel: "/repo",
  worktree: false,
  head: "abc",
  branch: "main",
  ahead: 0,
  behind: 0,
  tracking: null,
  marks: noMarks,
  entries: [],
};

test("each body shows exactly when its inputs say so (04-6)", () => {
  forEveryCombination(
    {
      view: ["files", "changes"],
      gitWrite: [false, true],
      git: [null, "none", FACTS],
      gitFailure: [null, "index.lock exists"],
      changed: [0, 2],
    },
    (input) => {
      const view = changesViewOf(input);
      const tag = view._tag;
      const known = input.git !== null && input.git !== "none";
      const changes = input.view === "changes";

      expect(tag === "Files").toBe(!changes);
      expect(tag === "Commit").toBe(changes && known && input.gitWrite);
      expect(tag === "ReadOnly").toBe(changes && known && !input.gitWrite);
      expect(tag === "NotRepository").toBe(changes && input.git === "none");
      expect(tag === "Reading").toBe(changes && input.git === null && input.gitFailure === null);
      expect(tag === "Unreadable").toBe(changes && input.git === null && input.gitFailure !== null);

      // The read-only list says it's empty exactly when no row is changed, and never otherwise.
      if (ChangesView.$is("ReadOnly")(view)) expect(view.empty).toBe(input.changed === 0);

      if (ChangesView.$is("Unreadable")(view)) expect(view.message).toBe(input.gitFailure ?? "");
    }
  );
});
