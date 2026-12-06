/**
 * ENG-1246: every view's sidebar names its Workspace through WorkspaceHeader, and every Output tab
 * draws its empty state through OutputEmpty, so neither drifts back to a local copy.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const RENDERER = join(import.meta.dir, "../..");

const read = (path: string) => readFileSync(join(RENDERER, path), "utf8");

const SIDEBARS = [
  "shell/sidebar/Sidebar.tsx",
  "features/review/ui/Queue.tsx",
  "features/editor/explorer/ui/Explorer.tsx",
  "features/data/ui/Sidebar.tsx",
  "features/traces/ui/sidebar/Header.tsx",
  "features/requests/ui/sidebar/Header.tsx",
  "features/exposure/ui/Sidebar.tsx",
  "features/vulnerabilities/ui/Sidebar.tsx",
];

const OUTPUT_TABS = [
  "features/session/ui/SessionOutput.tsx",
  "features/session/aside/AsideOutput.tsx",
  "features/browser/BrowserPane.tsx",
  "features/simulator/ui/states.tsx",
  "features/constellation/ui/ConstellationTab.tsx",
];

describe("one header and one empty state", () => {
  test.each(SIDEBARS)("%s names the Workspace through WorkspaceHeader", (path) => {
    const source = read(path);

    expect(source).toContain("<WorkspaceHeader");
    expect(source).not.toMatch(/<h1\b/);
  });

  test.each(OUTPUT_TABS)("%s draws its empty state through OutputEmpty", (path) => {
    const source = read(path);

    expect(source).toContain("<OutputEmpty");
    expect(source).not.toContain("<EmptyState");
  });
});
