import { expect, test } from "bun:test";
import type { DaemonClient } from "@polaris/client/rpc";
import {
  ApprovalDecision,
  ApprovalQuestion,
  ApprovalRequest,
  type Command,
  QuestionOption,
} from "@polaris/protocol";
import { Effect } from "effect";
import { commandApproval, originApproval, question } from "../fixtures.testing.ts";
import { answersInline, approvalDetail, askLine, quickQuestion } from "./lines.ts";
import { type Reply, respond } from "./respond.ts";

test("a command reads as a shell line", () => {
  expect(approvalDetail(commandApproval("s", "r", "cargo build --release"))).toEqual({
    text: "$ cargo build --release",
    tooLong: false,
    preview: "$ cargo build --release",
    note: null,
  });
});

test.each([
  ["grant", "Wants extra access"],
  ["headed-input", "Wants mouse and keyboard"],
] as const)("askLine uses plain copy for %s approvals", (kind, expected) => {
  const base = commandApproval("s", "r", "test");

  const approval = new ApprovalRequest({
    id: base.id,
    sessionId: base.sessionId,
    turnId: base.turnId,
    kind,
    title: base.title,
    detail: base.detail,
    options: base.options,
    openedAt: base.openedAt,
  });

  expect(askLine(approval)).toBe(expected);
});

test("a command's cd into its own agent session's directory isn't shown; one elsewhere is", () => {
  const own = commandApproval("s", "r", "cd /code/polaris/ && bun run backfill");
  const other = commandApproval("s", "r", "cd /tmp && rm -rf build");

  expect(approvalDetail(own, "/code/polaris")?.text).toBe("$ bun run backfill");
  expect(approvalDetail(other, "/code/polaris")?.text).toBe("$ cd /tmp && rm -rf build");
});

test("a command with a hidden part shows its exact text, says so, and isn't answered inline (V-547)", () => {
  const detail = approvalDetail(
    Object.assign(commandApproval("s", "r", "curl [secret]"), {
      detail: "Check the deploy",
      textExact: false,
    })
  );

  expect(detail).toMatchObject({
    text: "$ curl [secret]",
    note: "Part of this command is hidden because it holds a secret.",
  });
  expect(answersInline(detail)).toBe(false);
  expect(answersInline(approvalDetail(commandApproval("s", "r", "ls")))).toBe(true);
});

test("a long command's preview keeps what it runs at both ends", () => {
  const command = `bun run backfill ${"--table=orders ".repeat(30)}--dry-run=false`;
  const preview = approvalDetail(commandApproval("s", "r", command))?.preview ?? "";

  expect(preview).toStartWith("$ bun run backfill");
  expect(preview).toEndWith("--dry-run=false");
  expect(preview).toContain("…");
});

test.each([
  ["a command of many lines", "echo ok\nrm -rf ~/a\nrm -rf ~/b\nrm -rf ~/c\nrm -rf ~/d"],
  ["a very long command", `curl ${"x".repeat(400)}`],
])("%s is never approved from its first line", (_, command) => {
  const detail = approvalDetail(commandApproval("s", "r", command));

  expect(detail?.text).toBe(`$ ${command}`);
  expect(detail?.tooLong).toBe(true);
});

test("only a single single-choice question is answered with chips", () => {
  const single = question("s", "r", "Monthly or annually?", ["Annual", "Monthly"]);

  const which = (multiSelect: boolean) =>
    new ApprovalQuestion({
      header: "",
      question: "Which?",
      options: [new QuestionOption({ label: "A", description: null })],
      multiSelect,
    });

  const asking = (...questions: ReadonlyArray<ApprovalQuestion>) =>
    new ApprovalRequest({
      id: single.id,
      sessionId: single.sessionId,
      turnId: single.turnId,
      kind: "question",
      title: "Asked",
      detail: null,
      options: [],
      questions,
      openedAt: single.openedAt,
    });

  expect(quickQuestion(single)?.choices).toEqual(["Annual", "Monthly"]);
  expect(quickQuestion(asking(which(false)))?.choices).toEqual(["A"]);
  expect(quickQuestion(asking(which(true)))?.choices).toEqual([]);
  expect(quickQuestion(asking(which(false), which(false)))).toBeNull();
});

const sent = async (
  reply: Reply,
  approval: ApprovalRequest = question("s", "r", "Which?", ["Annual"])
) => {
  let command: Command | null = null;

  const dispatch = (payload: { readonly command: Command }) =>
    Effect.sync(() => {
      command = payload.command;

      return { sequence: null };
    });
  // SAFETY: respond dispatches without `discard`, so the reply is `{ sequence }` as here.

  const dispatchOnly = { dispatch: dispatch as DaemonClient["dispatch"] };
  // SAFETY: respond calls only dispatch; nothing else on the client is touched.
  const client = dispatchOnly as DaemonClient;

  await Effect.runPromise(respond(client, approval, reply));

  return command;
};

test.each([
  [{ kind: "approve" }, ApprovalDecision.cases.Allow.make({ remember: false })],
  [{ kind: "always" }, ApprovalDecision.cases.Allow.make({ remember: true })],
  [{ kind: "deny" }, ApprovalDecision.cases.Deny.make({ reason: null })],
  [
    { kind: "answer", text: "Annual" },
    ApprovalDecision.cases.Answer.make({ text: "Annual", answers: [["Annual"]] }),
  ],
] as const)("%p reaches the Daemon as %p", async (reply, decision) => {
  const command = await sent(reply);

  expect(command).toMatchObject({ requestId: "r", decision });
});

test.each([
  ["POST", "reads-and-writes"],
  ["GET", "reads"],
] as const)(
  "approving a %s to an origin names %s, which an older Daemon needs (ENG-1628)",
  async (method, originScope) => {
    expect(await sent({ kind: "approve" }, originApproval("s", "r", method))).toMatchObject({
      decision: ApprovalDecision.cases.Allow.make({ remember: false, originScope }),
    });
  }
);
