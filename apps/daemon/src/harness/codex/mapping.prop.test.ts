import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ApprovalDecision, Attachment, AttachmentId, TurnItem } from "@polaris/protocol";
import { gen, type Gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { Option, Schema } from "effect";
import {
  approvalDecision,
  elicitationDecision,
  hostPath,
  permissionsDecision,
  readableError,
  toPlanItem,
  toTurnItem,
  turnInput,
  userInputDecision,
} from "./mapping.ts";
import * as P from "./protocol.ts";

const itemIdGen = gen.constantFrom("id_1", "item-a", "msg_42", "call_9");

const shortTextGen = gen.constantFrom("", "hello", "line1\nline2", "  ");

const itemStatusGen = gen.constantFrom(
  "inProgress" as const,
  "completed" as const,
  "failed" as const,
  "declined" as const
);

const fileChangeEntryGen = gen.record({
  path: gen.constantFrom("a.ts", "src/b.ts", "README.md"),
  kind: gen.oneOf(
    gen.constant({ type: "add" as const }),
    gen.constant({ type: "delete" as const }),
    gen.constant({ type: "update" as const })
  ),
  diff: gen.option(gen.constantFrom("export const a = 1;\n", "@@ -1,1 +1,1 @@\n-old\n+new\n", ""), {
    nil: undefined,
  }),
});

const threadItemGen: Gen<P.ThreadItem> = gen.oneOf<P.ThreadItem>([
  gen.record({
    type: gen.constant("agentMessage" as const),
    id: itemIdGen,
    text: shortTextGen,
  }),
  gen.record({
    type: gen.constant("plan" as const),
    id: itemIdGen,
    text: shortTextGen,
  }),
  gen.record({
    type: gen.constant("reasoning" as const),
    id: itemIdGen,
    summary: gen.array(gen.constantFrom("step a", "step b"), { maxLength: 3 }),
    content: gen.array(gen.constantFrom("raw 1", "raw 2"), { maxLength: 3 }),
  }),
  gen.record({
    type: gen.constant("commandExecution" as const),
    id: itemIdGen,
    command: gen.constantFrom("ls", "bun test", "echo hi"),
    cwd: gen.constant("/repo"),
    status: itemStatusGen,
    aggregatedOutput: gen.option(gen.constantFrom("ok\n", "err")),
    exitCode: gen.option(gen.constantFrom(0, 1, 2)),
  }),
  gen.record({
    type: gen.constant("fileChange" as const),
    id: itemIdGen,
    changes: gen.array(fileChangeEntryGen, { minLength: 1, maxLength: 3 }),
    status: itemStatusGen,
  }),
  gen.record({
    type: gen.constant("mcpToolCall" as const),
    id: itemIdGen,
    server: gen.constantFrom("linear", "polaris_browser"),
    tool: gen.constantFrom("get_issue", "open"),
    status: gen.constantFrom("inProgress" as const, "completed" as const, "failed" as const),
    arguments: gen.constant({ q: "x" }),
    result: gen.option(gen.constant({ ok: true })),
    error: gen.option(gen.constant({ message: "boom" })),
  }),
  gen.record({
    type: gen.constant("dynamicToolCall" as const),
    id: itemIdGen,
    tool: gen.constantFrom("lookup", "search"),
    arguments: gen.constant({ k: 1 }),
    status: gen.constantFrom("inProgress" as const, "completed" as const, "failed" as const),
    contentItems: gen.option(gen.constant([{ type: "text", text: "ok" }])),
  }),
  gen.record({
    type: gen.constant("collabAgentToolCall" as const),
    id: itemIdGen,
    tool: gen.constantFrom("spawnAgent", "sendInput"),
    status: gen.constantFrom("inProgress", "completed", "failed"),
    prompt: gen.option(gen.constant("check files")),
    receiverThreadIds: gen.constant([]),
    model: gen.constant(null),
    agentsStates: gen.constant({}),
  }),
  gen.record({
    type: gen.constant("subAgentActivity" as const),
    id: itemIdGen,
    kind: gen.constantFrom(
      "started" as const,
      "interacted" as const,
      "interrupted" as const,
      "completed" as const
    ),
    agentThreadId: gen.constant("sub_1"),
    agentPath: gen.constant("/root/helper"),
  }),
  gen.record({
    type: gen.constant("webSearch" as const),
    id: itemIdGen,
    query: gen.constantFrom("bun test", "effect 4"),
  }),
  gen.record({
    type: gen.constant("imageView" as const),
    id: itemIdGen,
    path: gen.constantFrom("/repo/a.png", "file:///repo/shot%201.png"),
  }),
  gen.record({
    type: gen.constant("imageGeneration" as const),
    id: itemIdGen,
    status: gen.constantFrom("generating", "inProgress", "completed", "failed"),
    revisedPrompt: gen.option(gen.constant("a cabin")),
    savedPath: gen.option(gen.constantFrom("/tmp/out.png", "file:///tmp/out%201.png"), {
      nil: undefined,
    }),
    failure: gen.option(gen.constant({ message: "blocked" })),
  }),
  gen.record({
    type: gen.constant("userMessage" as const),
    id: itemIdGen,
    content: gen.constant([{ type: "text", text: "hi" }]),
  }),
  gen.record({
    type: gen.constantFrom("contextCompaction", "unknownFutureItem"),
    id: gen.option(itemIdGen, { nil: undefined }),
  }),
]);

const SKIPPED_TYPES = new Set(["userMessage", "contextCompaction", "unknownFutureItem"]);

const assertMappedItemDetails = (item: P.ThreadItem, mapped: TurnItem) => {
  if ("id" in item && item.id !== undefined) expect(mapped.id, "id-preserved").toBe(item.id);

  if (
    item.type === "commandExecution" &&
    "status" in item &&
    TurnItem.guards.CommandExecution(mapped)
  ) {
    expect(mapped.status === "running", "cmd-inProgress-running").toBe(
      item.status === "inProgress"
    );
  }

  if (item.type === "fileChange" && "changes" in item && TurnItem.guards.FileChange(mapped)) {
    expect(mapped.changes.length, "file-change-count").toBe(item.changes.length);

    for (const [i, change] of item.changes.entries()) {
      const wantKind = change.kind.type === "update" ? "modify" : change.kind.type;
      expect(mapped.changes[i]?.kind, "file-change-kind").toBe(wantKind);
    }
  }

  if (item.type === "reasoning" && "summary" in item && TurnItem.guards.Reasoning(mapped)) {
    const expected = (item.summary.length > 0 ? item.summary : item.content).join("\n\n");
    expect(mapped.text, "reasoning-summary-precedence").toBe(expected);
  }
};

propTest(
  "toTurnItem is deterministic, preserves item ids, and maps statuses and file kinds",
  property(threadItemGen, (item) => {
    const first = toTurnItem(item);
    const second = toTurnItem(item);
    expect(second, "deterministic").toEqual(first);

    if (SKIPPED_TYPES.has(item.type)) {
      expect(first, `skipped:${item.type}`).toBeNull();

      return;
    }

    if (item.type === "subAgentActivity" && "kind" in item && item.kind !== "started") {
      expect(first, "non-started-subagent-skipped").toBeNull();

      return;
    }

    expect(first !== null, `mapped:${item.type}`).toBe(true);

    if (first !== null) assertMappedItemDetails(item, first);
  })
);

/** Each raw path with the host path it must come out as. */
const pathGen = gen.oneOf(
  gen.constantFrom(
    ["/repo/a.png", "/repo/a.png"],
    ["/repo/my file.png", "/repo/my file.png"],
    ["file:///repo/a.png", "/repo/a.png"],
    ["file:///repo/before%201.png", "/repo/before 1.png"],
    ["file://localhost/repo/shot%202.png", "/repo/shot 2.png"],
    ["file://remote-host/repo/a.png", "file://remote-host/repo/a.png"],
    ["FILE:///repo/upper.png", "/repo/upper.png"],
    ["file:///%ZZbad", "file:///%ZZbad"],
    ["relative/path.txt", "relative/path.txt"],
    ["", ""]
  ),
  gen.string({ maxLength: 24 }).map((s) => [`file:///tmp/f${encodeURIComponent(s)}`, `/tmp/f${s}`])
);

propTest(
  "hostPath decodes file:/// and file://localhost/ URLs, keeps the rest, and is idempotent",
  property(pathGen, ([raw, expected]) => {
    const once = hostPath(raw);
    expect(once, "hostPath-normalized").toBe(expected);
    expect(hostPath(once), "hostPath-idempotent").toBe(once);
  })
);

const attachmentSpecGen = gen.record({
  name: gen.constantFrom("shot.png", "notes.txt", "spec.md", "pic.jpeg"),
  isImage: gen.bool(),
  inlineText: gen.option(gen.constantFrom("inline body", "selector: #a")),
});

/** The prompt, each inlined text and each non-inlined file's path all reach the one text input. */
const expectTextBody = (
  body: string,
  prompt: string,
  files: ReadonlyArray<Attachment>,
  inlined: ReadonlyMap<AttachmentId, string>
) => {
  if (prompt !== "") expect(body.includes(prompt), "prompt-present").toBe(true);

  for (const a of files) {
    const text = inlined.get(a.id);

    if (text !== undefined) expect(body.includes(text), "inlined-present").toBe(true);
    else expect(body.includes(a.hostPath), "path-present").toBe(true);
  }
};

propTest(
  "turnInput maps images to localImage, includes non-image files, and omits empty text for image-only messages",
  property(
    gen.constantFrom("", "hello", "review this"),
    gen.array(attachmentSpecGen, { maxLength: 5 }),
    (prompt, specs) => {
      const attachments: Array<Attachment> = [];
      const inlined = new Map<AttachmentId, string>();

      for (const [i, spec] of specs.entries()) {
        const id = AttachmentId.make(`att_${i}`);
        attachments.push(
          new Attachment({
            id,
            name: `${i}-${spec.name}`,
            mimeType: spec.isImage ? "image/png" : "text/plain",
            size: 10,
            hostPath: `/staging/${i}-${spec.name}`,
            width: null,
            height: null,
          })
        );

        if (!spec.isImage && spec.inlineText !== null) inlined.set(id, spec.inlineText);
      }

      const out = turnInput(prompt, attachments, inlined);
      const imageSpecs = attachments.filter((a) => a.mimeType.startsWith("image/"));
      const nonImageSpecs = attachments.filter((a) => !a.mimeType.startsWith("image/"));
      const localImages = out.filter((item) => item.type === "localImage");
      const textItems = out.filter((item) => item.type === "text");

      expect(localImages.length, "image-count").toBe(imageSpecs.length);
      expect(
        localImages.map((img) => img.path),
        "image-paths-order"
      ).toEqual(imageSpecs.map((a) => a.hostPath));

      if (prompt === "" && nonImageSpecs.length === 0 && imageSpecs.length > 0) {
        expect(textItems.length, "no-empty-text-for-image-only").toBe(0);
      } else {
        expect(textItems.length, "single-text-input").toBe(1);
        expectTextBody(textItems[0]?.text ?? "", prompt, nonImageSpecs, inlined);
      }
    }
  )
);

const planStepGen = gen.record({
  step: gen.constantFrom("read", "write", "test"),
  status: gen.constantFrom("pending" as const, "inProgress" as const, "completed" as const),
});

propTest(
  "toPlanItem preserves step count, maps inProgress, and normalizes blank explanation",
  property(
    itemIdGen,
    gen.array(planStepGen, { maxLength: 5 }),
    gen.option(gen.constantFrom("", "   ", "Plan note"), { nil: undefined }),
    (id, plan, explanation) => {
      const mapped = toPlanItem(id, { plan, explanation });
      expect(TurnItem.guards.Plan(mapped), "is-plan").toBe(true);

      if (!TurnItem.guards.Plan(mapped)) return;

      expect(mapped.id, "plan-id").toBe(id);
      expect(mapped.steps.length, "plan-step-count").toBe(plan.length);

      for (const [i, s] of plan.entries()) {
        expect(mapped.steps[i]?.status, "plan-step-status").toBe(
          s.status === "inProgress" ? "in-progress" : s.status
        );
      }

      const trimmed = explanation?.trim() ?? "";
      expect(mapped.explanation, "plan-explanation").toBe(trimmed === "" ? null : trimmed);
    }
  )
);

const decisionGen = gen.oneOf<ApprovalDecision>([
  gen.bool().map((remember) => ApprovalDecision.cases.Allow.make({ remember })),
  gen.option(gen.constant("no")).map((reason) => ApprovalDecision.cases.Deny.make({ reason })),
  gen.constantFrom("yes", "option A").map((text) => ApprovalDecision.cases.Answer.make({ text })),
  gen.constant(ApprovalDecision.cases.Provided.make({})),
]);

propTest(
  "approval decision mappers enforce deny semantics and never over-grant permissions",
  property(decisionGen, gen.bool(), gen.bool(), (decision, wantNet, wantFs) => {
    const reqPerms = {
      network: wantNet ? { enabled: true } : null,
      fileSystem: wantFs ? { read: ["/repo"], write: null } : null,
    };

    const permOut = permissionsDecision(reqPerms, decision);
    const cmdOut = approvalDecision(decision);
    const elicitOut = elicitationDecision(decision);

    const inputOut = userInputDecision(
      [{ id: "q1", header: "H", question: "Q?", options: [{ label: "Opt1", description: "" }] }],
      decision
    );

    if (ApprovalDecision.guards.Allow(decision)) {
      expect(cmdOut.decision, "allow-cmd").toBe(decision.remember ? "acceptForSession" : "accept");
      expect(permOut.scope, "allow-scope").toBe(decision.remember ? "session" : "turn");
      expect("network" in permOut.permissions, "network-only-if-requested").toBe(wantNet);
      expect("fileSystem" in permOut.permissions, "fs-only-if-requested").toBe(wantFs);
      expect(elicitOut.action, "allow-elicit").toBe("accept");
      expect(inputOut.answers.q1?.answers, "allow-picks-first-option").toEqual(["Opt1"]);
    } else {
      expect(cmdOut.decision, "non-allow-declines").toBe("decline");
      expect(permOut.permissions, "non-allow-no-perms").toEqual({});
      expect(permOut.scope, "non-allow-turn-scope").toBe("turn");

      if (ApprovalDecision.guards.Deny(decision)) {
        expect(elicitOut.action, "deny-elicit").toBe("decline");
        expect(inputOut.answers, "deny-empty-answers").toEqual({});
      }
    }
  })
);

propTest(
  "readableError unwraps JSON API errors and never throws on arbitrary text",
  property(
    gen.constantFrom("plain failure", "prefix {bad json", "model 'gpt-9' is not supported"),
    gen.bool(),
    (inner, wrapJson) => {
      const raw = wrapJson
        ? `status 400: ${JSON.stringify({ type: "error", error: { message: inner } })}`
        : inner;

      const out = readableError(raw);
      expect(out.length > 0, "non-empty-error").toBe(true);

      if (wrapJson) expect(out.includes(inner), "contains-inner-message").toBe(true);

      if (inner.includes("model 'gpt-9' is not"))
        expect(out.includes("gpt-9"), "names-rejected-model").toBe(true);
    }
  )
);

const FixtureFrame = Schema.Struct({
  dir: Schema.String,
  msg: Schema.Struct({
    method: Schema.optional(Schema.String),
    params: Schema.optional(Schema.Struct({ item: Schema.Unknown })),
  }),
});

const decodeFixtureFrame = Schema.decodeUnknownOption(FixtureFrame);

const decodeThreadItem = Schema.decodeUnknownOption(P.ThreadItem);

const checkCodexFixtureLine = (file: string, line: string) => {
  const frame = decodeFixtureFrame(JSON.parse(line));

  if (Option.isNone(frame)) return;
  const method = frame.value.msg.method;

  if (method !== "item/started" && method !== "item/completed") return;
  const item = decodeThreadItem(frame.value.msg.params?.item);

  if (Option.isNone(item)) return;
  const first = toTurnItem(item.value);
  const second = toTurnItem(item.value);
  expect(second, `${file}:deterministic`).toEqual(first);

  if (first !== null && "id" in item.value && item.value.id !== undefined)
    expect(first.id, `${file}:id-preserved`).toBe(item.value.id);
};

test("recorded Codex fixtures map deterministically with matching ids", () => {
  for (const file of ["full-turn.jsonl", "slash-turns.jsonl", "subagent-turn.jsonl"]) {
    const lines = readFileSync(join(import.meta.dir, "fixtures", file), "utf8")
      .split("\n")
      .filter((line) => line.trim() !== "");

    for (const line of lines) checkCodexFixtureLine(file, line);
  }
});
