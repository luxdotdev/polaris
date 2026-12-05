/** Which git checkout a directory is in, so a start can tell a Worktree Polaris hasn't recorded. */
import { Effect } from "effect";
import { basename, dirname } from "node:path";
import { gitTextEffect, mayBeInWorkTree } from "../../git/git.ts";
import { canonical } from "./placement.ts";

/** A git checkout: its top directory and its main repository, both real paths. */
export interface Checkout {
  readonly toplevel: string;
  readonly repo: string;
}

export type CheckoutProbe = (path: string) => Effect.Effect<Checkout | null>;

/** The checkout holding `path`; null outside git or when git can't say. */
export const gitCheckout: CheckoutProbe = (path) =>
  mayBeInWorkTree(path)
    ? gitTextEffect(path, [
        "rev-parse",
        "--path-format=absolute",
        "--show-toplevel",
        "--git-common-dir",
      ]).pipe(
        Effect.map((text): Checkout | null => {
          const [toplevel, common] = text.split("\n");

          if (toplevel === undefined || common === undefined) return null;

          return {
            toplevel: canonical(toplevel),
            repo: canonical(basename(common) === ".git" ? dirname(common) : common),
          };
        }),
        Effect.orElseSucceed(() => null)
      )
    : Effect.succeed(null);
