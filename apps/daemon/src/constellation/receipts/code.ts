/** Which code a recorded check ran on, beside the code a Claim or an Accept is about (ADR 0011). */
import { realpath } from "node:fs/promises";
import {
  type Attempt,
  type CheckedCode,
  CheckReceipt,
  type TurnItem,
  type UnverifiedRun,
} from "@polaris/protocol";
import { Predicate } from "effect";
import type { RecordedCheck } from "../../engine/constellation.inputs.ts";
import { runGitRaw } from "../../git/git.ts";

type Command = Extract<TurnItem, { readonly _tag: "CommandExecution" }>;

/** The code under review, and the checkouts (canonical paths) a check of it runs in. */
export interface Reviewed {
  readonly claimed: string | null;
  readonly merged: string | null;
  readonly checkouts: ReadonlyArray<string>;
}

const none = () => null;

/** The tree of a commit in the repository at `path`; null when it can't be read there. */
export const treeOf = async (path: string, commit: string): Promise<string | null> => {
  const args = ["rev-parse", "--verify", "--quiet", `${commit}^{tree}`];
  const found = await runGitRaw(path, args).catch(none);

  return found?.code === 0 ? new TextDecoder().decode(found.stdout).trim() || null : null;
};

/** `paths` as git and the recorder name them; one that is gone keeps its name. */
export const canonicalPaths = (paths: ReadonlyArray<string>) =>
  Promise.all(
    paths.map((path) => {
      const itself = () => path;

      return realpath(path).catch(itself);
    })
  );

/** Commits, amends and rebases that keep the tree keep a check; any other change of it doesn't. */
export const codeOf = ({ ranOn }: Command, reviewed: Reviewed): CheckedCode => {
  if (ranOn === undefined) return "unknown";

  if (!reviewed.checkouts.includes(ranOn.root)) return "elsewhere";

  if (ranOn.tree === null) return "changed";

  if (ranOn.tree === reviewed.claimed) return "claimed";

  return ranOn.tree === reviewed.merged ? "merged" : "other";
};

export const checkedAgainst = (check: RecordedCheck, reviewed: Reviewed): RecordedCheck =>
  Predicate.isTagged(check.item, "CommandExecution")
    ? { ...check, code: codeOf(check.item, reviewed) }
    : check;

/** What a pass that verifies nothing ran on, in a few words. */
export const ranWords = ({
  by,
  code,
  directory,
}: Pick<UnverifiedRun, "by" | "code" | "directory">): string => {
  if (code === "other") return by === "lead" ? "on different code" : "on earlier code";

  if (code === "changed") return "while its files changed";

  if (code === "elsewhere") return directory === undefined ? "elsewhere" : `in ${directory}`;

  return "on code Polaris did not record";
};

const RECEIPT_COMMAND = 300;

/** A recorded command as its receipt: Verified on the reviewed code, else reported with what it ran on. */
export const recordedReceipt = (
  { label, item }: Extract<CheckReceipt, { readonly _tag: "Verified" }>,
  ran: Command,
  code: CheckedCode,
  by: UnverifiedRun["by"]
): CheckReceipt => {
  const command =
    ran.command.length > RECEIPT_COMMAND
      ? `${ran.command.slice(0, RECEIPT_COMMAND)}…`
      : ran.command;

  if (code === "claimed" || code === "merged")
    return CheckReceipt.cases.Verified.make({ label, item, command, ranBy: by, code });

  const directory = code === "elsewhere" ? { directory: ran.ranOn?.root ?? ran.cwd } : {};
  const where = { item, by, code, ...directory };

  return CheckReceipt.cases.Reported.make({
    label,
    text: `Exited ${ran.exitCode ?? "without a code"} ${ranWords(where)}`,
    command,
    exitCode: ran.exitCode,
    ran: where,
  });
};

/** The Claim's own receipts, already judged: an Accept that repeats one doesn't judge it again. */
export const judgedReceipts = (attempt: Pick<Attempt, "claim">) =>
  (attempt.claim?.receipts ?? []).filter((receipt) =>
    CheckReceipt.guards.Verified(receipt) ? receipt.code !== undefined : receipt.ran !== undefined
  );
