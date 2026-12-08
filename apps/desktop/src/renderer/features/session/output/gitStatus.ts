/** The rail's git facts for a session's cwd: `git.status`, again on each burst of file changes. */
import { useEffect, useState } from "react";
import { useApp, useConnection } from "../../../shell/hooks.ts";
import { polaris } from "../../bridge.ts";
import { workspacePathMissing } from "../workspacePresence.ts";

export type GitFacts =
  | { readonly kind: "loading" }
  | { readonly kind: "none"; readonly message: string }
  | {
      readonly kind: "ready";
      readonly branch: string | null;
      readonly changed: number;
      readonly ahead: number;
      readonly behind: number;
    };

export const useGitFacts = (hostKey: string, cwd: string | null, tick: number): GitFacts => {
  const [facts, setFacts] = useState<{ key: string; value: GitFacts } | null>(null);
  const key = `${hostKey}\u0000${cwd ?? ""}`;
  const app = useConnection().store;
  const missing = useApp((s) => cwd !== null && workspacePathMissing(s, hostKey, cwd));

  useEffect(() => {
    if (cwd === null || missing || workspacePathMissing(app.getState(), hostKey, cwd))
      return undefined;
    let live = true;

    void polaris()
      .request("git.status", { hostKey, cwd })
      .then((result) => {
        if (!live || workspacePathMissing(app.getState(), hostKey, cwd)) return;

        const value: GitFacts = result.ok
          ? {
              kind: "ready",
              branch: result.value.branch,
              changed: result.value.entries.length,
              ahead: result.value.ahead,
              behind: result.value.behind,
            }
          : { kind: "none", message: result.error.message };

        setFacts({ key, value });
      });

    return () => {
      live = false;
    };
  }, [app, hostKey, cwd, key, tick, missing]);

  return facts?.key === key ? facts.value : { kind: "loading" };
};

/**
 * The rail's branch line; null leaves it out. On a Host shared with you its git status is the
 * owner's to read, so a refusal there says nothing about the repository.
 */
export const branchLine = (git: GitFacts, theirs: boolean): string | null => {
  if (git.kind === "ready") return git.branch ?? "detached HEAD";

  if (theirs) return null;

  return git.kind === "none" ? "Not a git repository" : "";
};
