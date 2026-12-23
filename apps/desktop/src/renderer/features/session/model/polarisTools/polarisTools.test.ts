import { describe, expect, test } from "bun:test";
import { TurnItem } from "@polaris/protocol";
import { polarisToolView, withBanner } from "./index.ts";
import { scrubIds, sessionSegment } from "./ids.ts";

type Status = "running" | "completed" | "failed" | "declined";

/** A tool call as the Harness passes it: JSON input, and a reply as text or as JSON. */
const call = (
  name: string,
  input: string,
  output: { readonly text?: string; readonly json?: string } = {},
  status: Status = "completed"
) => {
  const item = TurnItem.cases.ToolCall.make({
    id: "t1",
    name,
    input: JSON.parse(input),
    output: output.json === undefined ? (output.text ?? null) : JSON.parse(output.json),
    status,
  });

  const view = polarisToolView(item);

  if (view === null) throw new Error(`${name} is a Polaris tool`);

  return view;
};

const line = (view: ReturnType<typeof call>) =>
  [view.verb, view.subject?.text, ...view.detail.map((d) => d.text)]
    .filter((part) => part !== undefined && part !== "")
    .join(" ");

const recorded = (summary: string, revision = 9) => ({
  text: `${summary}\nRevision: ${revision}\nNext: Continue.`,
});

describe("polarisToolView", () => {
  test("only Polaris's tools, whichever Harness named them", () => {
    const read = TurnItem.cases.ToolCall.make({
      id: "r",
      name: "Read",
      input: {},
      output: null,
      status: "completed",
    });

    expect(polarisToolView(read)).toBeNull();
    expect(call("mcp__polaris__status", "{}").tool).toBe("status");
    expect(call("polaris.status", "{}").tool).toBe("status");
    expect(call("polaris_1.status", "{}").tool).toBe("status");
  });

  test.each([
    ["", "Started B1 Codex · gpt-5.5 · Vega Studio"],
    [',"serviceTier":"priority"', "Started B1 Codex · gpt-5.5 · fast mode · Vega Studio"],
  ])("dispatch reads as the Task started and where, never JSON (%s)", (tier, expected) => {
    const view = call(
      "mcp__polaris__dispatch",
      `{"tasks":[{"taskId":"B1","worker":{"host":"Vega Studio","selection":{"harness":"codex","model":"gpt-5.5"${tier}}}}]}`,
      recorded("Dispatch recorded.")
    );

    expect(line(view)).toBe(expected);
    expect(view.detail[0]?.hue).toBe("codex");
    expect(view.reply).toBe("Dispatch recorded · revision 9");
    expect(view.links).toEqual([{ label: "Open B1", taskId: "B1" }]);
    expect(view.raw.input).toContain('"taskId": "B1"');
  });

  test("a plan is its Tasks: added, edited, canceled", () => {
    const view = call(
      "polaris.plan",
      `{"start":{"name":"Constellations v1","workspaceId":"w"},"operations":[
        {"_tag":"Add","task":{"id":"B6","title":"Lease bench","kind":"task","deps":["B2"]}},
        {"_tag":"Add","task":{"id":"G2","title":"Spec and tools merged","kind":"gate"}},
        {"_tag":"Edit","taskId":"A2","revision":1,"task":{"deps":null,"brief":null}},
        {"_tag":"Cancel","taskId":"A3","revision":1}]}`
    );

    expect(line(view)).toBe(
      "Planned 4 tasks started Constellations v1 · 1 gate · edited A2 · canceled A3"
    );

    const rows = view.well?.kind === "tasks" ? view.well.rows : [];

    expect(rows.map((r) => [r.id, r.change[0]?.text, r.struck])).toEqual([
      ["B6", "added", false],
      ["G2", "added", false],
      ["A2", "edited", false],
      ["A3", "canceled", true],
    ]);
  });

  test("a claim shows its head, checks and what isn't done", () => {
    const view = call(
      "mcp__polaris__claim",
      `{"claim":{"branch":"polaris/b1-quint","head":"3f9c2e1a0b9d8c7e","commits":["a","b","c"],
        "receipts":[{"_tag":"Verified","label":"spec","item":{}},
          {"_tag":"Reported","label":"trace","text":"failed","exitCode":1},
          {"_tag":"Reported","label":"smoke","text":"ran it"}],
        "notDone":["Trace validation of the handover log"],"followups":[],"questions":[],
        "outsideArea":[],"decisions":[],"summary":"Seven of eight properties hold."}}`
    );

    expect(line(view)).toBe("Claimed 3f9c2e1 · 3 checks · 1 not done");

    const checks = view.well?.kind === "fields" ? view.well.checks : [];

    expect(checks.map((c) => c.state)).toEqual(["passed", "failed", "reported"]);
  });

  test.each([
    ["flat, as since ENG-1234", '{"text":"Approve the API change?","to":"user","blocking":true}'],
    [
      "nested, as before",
      '{"question":{"id":"api","to":"user","text":"Approve the API change?","blocking":true}}',
    ],
  ])("ask shows its question and blocking mark however it was sent (%s)", (_sender, input) => {
    const view = call("mcp__polaris__ask", input);

    expect(line(view)).toBe("Asked you Approve the API change? · blocking");
  });

  test("a flat claim shows its head, checks and what isn't done like a nested one", () => {
    const view = call(
      "mcp__polaris__claim",
      `{"head":"3f9c2e1a0b9d8c7e","receipts":[{"label":"spec","command":"bun run spec"},
        {"label":"trace","text":"failed","exitCode":1},{"label":"smoke","text":"ran it"}],
        "notDone":["Trace validation of the handover log"],"summary":"Seven of eight properties hold."}`
    );

    expect(line(view)).toBe("Claimed 3f9c2e1 · 3 checks · 1 not done");

    const checks = view.well?.kind === "fields" ? view.well.checks : [];

    expect(checks.map((c) => c.state)).toEqual(["passed", "failed", "reported"]);
  });

  test("a refusal is Polaris's finding, neutral, with its fix", () => {
    const view = call(
      "mcp__polaris__review",
      '{"task":"B1","revision":2,"action":{"_tag":"Accept","mergedHead":"abc","receipts":[]}}',
      {
        json: JSON.stringify({
          content: [
            {
              type: "text",
              text: "E-REVISION: Attempt changed\nFix: Read status and retry with the current Attempt revision.\nRevision: 12\nNext: Apply these fixes and retry.",
            },
          ],
          isError: true,
        }),
      }
    );

    expect(view.phase).toBe("refused");
    expect(line(view)).toBe("Didn't accept B1 attempt changed");
    expect(view.caption).toBe("rejected");

    expect(view.refusal).toEqual({
      code: "E-REVISION",
      message: "Attempt changed",
      fix: "Read status and retry with the current Attempt revision.",
    });
    expect(view.reply).toBe("Nothing changed · revision 12");
  });

  test("pending reads in the present", () => {
    const view = call(
      "polaris.dispatch",
      '{"tasks":[{"taskId":"B5","worker":{"host":"devbox"}}]}',
      {},
      "running"
    );

    expect(view.verb).toBe("Starting");
    expect(view.phase).toBe("pending");
  });

  test("wait_for_command: the command, its exit, and a timeout that isn't a failure", () => {
    const finished = call("polaris.wait_for_command", "{}", {
      text: "Finished: bun test (exit 1)\n 1653 pass\n 2 fail\nNext: Continue with the results.",
    });

    expect(line(finished)).toBe("Waited for bun test · exit 1");
    expect(finished.detail[0]?.tone).toBe("failed");
    expect(finished.well).toEqual({ kind: "tail", text: " 1653 pass\n 2 fail" });

    const still = call("polaris.wait_for_command", '{"timeoutSeconds":45}', {
      text: "Still running after 45s:\n- t1: bun dev\nNext: Call wait_for_command again.",
    });

    expect(line(still)).toBe("Waited 45s bun dev is still running");
    expect(still.caption).toBe("timed out, not failed");
    expect(still.phase).toBe("done");

    const idle = call("polaris.wait_for_command", "{}", {
      text: "No background commands are running.\nNext: Continue.",
    });

    expect(line(idle)).toBe("Nothing was running to wait for");
    expect(call("polaris.wait_for_command", '{"timeoutSeconds":30}', {}, "running").caption).toBe(
      "up to 30s"
    );
  });

  test("notify: the notification as sent, and whether its banner showed", () => {
    const sent = call(
      "mcp__polaris__notify",
      '{"title":"B1 is ready","body":"Seven of eight hold."}',
      {
        text: "Notification sent.\nNext: Continue.",
      }
    );

    expect(sent.well).toEqual({
      kind: "banner",
      title: "B1 is ready",
      body: "Seven of eight hold.",
    });
    expect(sent.notice).toEqual({ title: "B1 is ready", body: "Seven of eight hold." });
    expect(withBanner(sent, "shown").caption).toBe("banner shown");
    expect(withBanner(sent, "here").caption).toBe("no banner, you were here");
    expect(withBanner(sent, null).caption).toBeNull();

    const limited = call("mcp__polaris__notify", '{"title":"Tests pass"}', {
      text: "error: E-RATE: This session notified the user moments ago\nFix: Notify again in 12s.\nRevision: 0\nNext: Apply these fixes and retry.",
    });

    expect(line(limited)).toBe("Didn't notify you Tests pass too soon after the last one");
    expect(limited.caption).toBe("rate-limited");
    expect(limited.reply).toBe("Nothing changed");
    expect(withBanner(limited, "shown")).toBe(limited);
  });

  test.each([
    [
      "Saved. The secret is in /home/u/.polaris/secrets/sessions/s1/ab12, readable for 24 hours.",
      "saved securely",
    ],
    ["The user declined.\nCarry on without it.", "declined"],
    ["No answer in 10 minutes; the request was withdrawn.", "timed out"],
  ])("request_secret: the label it asked for, and how it ended (%#)", (text, caption) => {
    const view = call(
      "mcp__polaris__request_secret",
      '{"label":"Tailscale auth key","reason":"To join the tailnet"}',
      { text }
    );

    expect(line(view)).toBe("Asked you for a secret Tailscale auth key");
    expect(view.caption).toBe(caption);
  });

  test("read_worker: whose Turns, each one's state and reply", () => {
    const view = call("polaris.read_worker", '{"task":"B2","turns":2}', {
      text: [
        "Task B2 · Attempt a1",
        "# Lead and worker MCP tools",
        "",
        "## Turn 4 · completed · started 2026-10-11T13:52:00Z",
        "Prompt: go",
        "Assistant: The tools register.",
        "$ bun test (exit 0)",
        "",
        "## Turn 5 · working · started 2026-10-11T14:06:00Z",
        "Prompt: next",
        "Next: Steer with message, or review its Claim when it arrives.",
      ].join("\n"),
    });

    expect(line(view)).toBe("Read B2's last 2 turns");
    expect(view.links).toEqual([{ label: "Open B2", taskId: "B2" }]);

    const turns = view.well?.kind === "turns" ? view.well.turns : [];

    expect(turns.map((t) => [t.reply, t.commands])).toEqual([
      ["The tools register.", ["$ bun test (exit 0)"]],
      [null, []],
    ]);
  });

  test("the worker's own tools in glossary words", () => {
    expect(line(call("polaris.block", '{"on":["F1b"],"reason":"Needs the feed URL"}'))).toBe(
      "Blocked on F1b Needs the feed URL"
    );
    expect(call("polaris.block", '{"on":[],"reason":"Specs disagree"}').verb).toBe(
      "Waiting for the lead"
    );
    expect(line(call("polaris.progress", '{"note":"Rows at 32px","completed":3,"total":5}'))).toBe(
      "Reported progress 3 of 5 Rows at 32px"
    );

    const asked = call(
      "polaris.ask",
      '{"question":{"id":"q","to":"user","text":"Wire format?","blocking":false}}'
    );

    expect(asked.caption).toBe("Answer in Needs you");
    expect(line(call("polaris.message", '{"to":"all","text":"Rebase on main."}'))).toBe(
      "Messaged all workers “Rebase on main.”"
    );
    expect(line(call("polaris.set_state", '{"action":{"_tag":"Pause"}}'))).toBe(
      "Paused the constellation"
    );
  });

  test.each([
    [
      '{"task":"L1","action":{"_tag":"End","reason":"V21 needs a design change"}}',
      "Ended L1",
      "no new round starts",
    ],
    [
      '{"task":"L1","action":{"_tag":"RaiseCap","cap":6}}',
      "Raised the cap of L1 to 6 rounds",
      "the next round starts",
    ],
    [
      '{"task":"L1","action":{"_tag":"Tighten","until":{"_tag":"Count","of":{"_tag":"OpenVulnerabilities","severity":"medium"},"atMost":0}}}',
      "Tightened L1 to no open vulnerability ≥ Medium",
      "the next check reads it",
    ],
    ['{"task":"L1","action":{"_tag":"Recheck"}}', "Rechecked L1", null],
    [
      '{"task":"L1","action":{"_tag":"HandUp","reason":"Raise or end?"}}',
      "Handed up L1",
      "you decide",
    ],
  ])("loop reads as what happened to the Loop (%s)", (input, expected, caption) => {
    const view = call("mcp__polaris__loop", input);

    expect(line(view)).toBe(expected);
    expect(view.caption).toBe(caption);
  });

  test("a Loop in a plan carries its condition and cap", () => {
    const view = call(
      "mcp__polaris__plan",
      `{"operations":[{"_tag":"Add","task":{"id":"L1","title":"Lint until clean",
        "loop":{"until":{"_tag":"Command","command":"bun run lint"},"cap":4}}}]}`
    );

    const rows = view.well?.kind === "tasks" ? view.well.rows : [];

    expect(rows[0]?.note).toEqual([
      { text: "loop until" },
      { text: "bun run lint", mono: true },
      { text: "passes · cap 4" },
    ]);
  });

  test("an unknown or malformed call still reads, never as JSON", () => {
    expect(line(call("polaris.pin", '{"anything":1}'))).toBe("Ran pin");
    expect(line(call("polaris.dispatch", '"not an object"'))).toBe("Started ready tasks");
    expect(call("polaris.status", "{}", {}, "failed").refusal?.message).toBe(
      "The call didn't reach Polaris"
    );
  });
});

describe("history tools", () => {
  const SEARCHED = [
    '2 matches for "flaky test" in 40 Turns of 3 sessions, newest first.',
    '- s-abc "Fix the flaky test" · Turn 4 · 2026-11-09T13:52:00Z · reply: the flaky test was a race',
    '- s-def "" · Turn 2 · 2026-11-08T09:00:00Z · command: $ bun test flaky',
    "Next: Read a match in full with read_history and since.",
  ].join("\n");

  test("search_history: the query and scope, the match count, each snippet under its session", () => {
    const view = call(
      "mcp__polaris__search_history",
      '{"query":"flaky test","scope":"workspace"}',
      { text: SEARCHED }
    );

    expect(line(view)).toBe("Searched history for “flaky test” in this workspace");
    expect(view.caption).toBe("2 matches");
    const rows = view.well?.kind === "history" ? view.well.rows : [];

    expect(rows.map((r) => [r.session, r.text])).toEqual([
      [{ id: "s-abc", title: "Fix the flaky test" }, "the flaky test was a race"],
      [{ id: "s-def", title: "Untitled" }, "$ bun test flaky"],
    ]);
    expect(rows[0]?.heading).toStartWith("Turn 4 · reply");
  });

  test("search_history in one session names no other, and an empty search says so", () => {
    const view = call("polaris.search_history", '{"query":"deploy"}', {
      text: 'No matches for "deploy" in 12 Turns of 1 sessions, newest first.\nNext: Continue.',
    });

    expect(line(view)).toBe("Searched history for “deploy” in this session");
    expect(view.caption).toBe("no matches");
    expect(view.well).toBeNull();
  });

  test("sessions: the scope and how many, each session with its Harness, state and Turns", () => {
    const view = call("mcp__polaris__sessions", '{"scope":"host","query":"lint"}', {
      text: [
        "1 sessions:",
        '- s-abc · "Lint ratchet" · codex · idle · 7 Turns · updated 2026-11-09T10:00:00Z · (this session) · polaris',
        "Next: Search one with search_history, or read it with read_history.",
      ].join("\n"),
    });

    expect(line(view)).toBe("Listed sessions “lint” on this host");
    expect(view.caption).toBe("1 session");
    expect(view.well).toEqual({
      kind: "history",
      rows: [
        {
          session: { id: "s-abc", title: "Lint ratchet" },
          heading: "codex · idle · 7 turns · this session",
          text: null,
        },
      ],
    });
  });

  test("read_history: whose Turns, and the session it read opens from the row", () => {
    const view = call("polaris.read_history", '{"session":"Fix the flaky test","turns":1}', {
      text: [
        "Session s-abc",
        "## Turn 4 · completed · started 2026-11-09T13:52:00Z",
        "Assistant: The race is gone.",
        "Next: Continue with what you found.",
      ].join("\n"),
    });

    expect(line(view)).toBe("Read Fix the flaky test · last 1 turn");
    expect(view.reply).toBeNull();
    expect(view.sessions).toEqual([{ id: "s-abc", title: "Fix the flaky test" }]);
    expect(view.well?.kind === "turns" ? view.well.turns.map((t) => t.reply) : []).toEqual([
      "The race is gone.",
    ]);
  });

  test("read_history by id names the session, never its id, and opens it as Open session", () => {
    const id = "session_bfc65d59-a3cc-4d58-bc1f-b53482b0b4d7";

    const view = call("mcp__polaris__read_history", `{"session":"${id}","turns":1}`, {
      text: `Session ${id}\nNext: Continue with what you found.`,
    });

    expect(view.subject).toEqual({ text: "bfc65d59", mono: true, session: id });
    expect(view.sessions).toEqual([{ id, title: null }]);
    expect(view.reply).toBeNull();
  });
});

const CALL = "mcp:4f1c9a2e-7b3d-5e60-8a91-c2d4e6f80b13";

describe("worker refs from a call without a requestId", () => {
  test("its worker reads as its Task's and keeps its session link", () => {
    const ref = `${CALL}:B1:worker`;

    expect(sessionSegment(ref)).toEqual({ text: "B1's worker", session: ref });
    expect(scrubIds(`Sent to ${ref}.`)).toBe("Sent to B1's worker.");
  });
});

describe("no raw ids outside Show raw", () => {
  const attempt = "mcp:e531f023593d6dc1738e4c1a9b2f5d7e8a0c3b6d:G:attempt";

  test.each([
    [`E-REVISION: Attempt ${attempt} is at revision 3`, "attempt changed"],
    [`E-REVIEW: Attempt ${attempt} has no Claim to review`, "no claim to review"],
    [
      `E-REVISION: Attempt ${attempt}'s Claim changed at revision 6; it now claims 3f9c2e1aa4b5c6d7e8f90a1b2c3d4e5f6a7b8c9d`,
      "its claim changed; it now claims 3f9c2e1",
    ],
    [
      "E-MERGE-CONFLICT: Merging polaris/0b1e/G-x at 3f9c2e1aa4b5c6d7e8f90a1b2c3d4e5f6a7b8c9d into main conflicts in DESIGN.md; nothing was merged",
      "merge conflicts in DESIGN.md",
    ],
    [`E-TASK-ACTIVE: Task G has active Attempt ${attempt}`, "already has an active attempt"],
    // An MCP call without a requestId commits under `mcp:<uuid>`, a Loop's later Round too.
    [`E-TASK-ACTIVE: Task G has active Attempt ${CALL}:G:attempt`, "already has an active attempt"],
  ])("a refusal says what was wrong without its refs (%s)", (finding, detail) => {
    const view = call(
      "mcp__polaris__review",
      '{"task":"G","action":{"_tag":"Accept"}}',
      {
        text: `${finding}\nFix: Read status.\nRevision: 4\nNext: Apply these fixes and retry.`,
      },
      "failed"
    );

    expect(line(view)).toBe(`Didn't accept G ${detail}`);
    expect(view.refusal?.message).not.toContain("mcp:");
    expect(view.raw.output).toContain(finding);
  });

  test.each([
    [
      'Error: MCP error -32602: Input validation error: Invalid arguments for tool claim: [\n  {"code":"invalid_type","path":["claim"],"message":"Invalid input: expected object, received undefined"}\n]',
      "invalid input: claim: expected object, received undefined",
    ],
    ["InputValidationError: JSON parse failed (7509 bytes)", "the input wasn't valid JSON"],
    ["Error: Schema validation failed", "the input didn't match the tool's schema"],
  ])("a Harness's own failure in words (%s)", (text, detail) => {
    const view = call("mcp__polaris__claim", "{}", { text }, "failed");

    expect(view.detail).toEqual([{ text: detail }]);
  });

  test("a session a worker runs in reads by its short id until the Host names it", () => {
    const id = "40aafec7-69a2-42a1-a939-717f22e7b557";

    const view = call(
      "mcp__polaris__dispatch",
      `{"tasks":[{"taskId":"G4","worker":{"session":"${id}"}}]}`
    );

    expect(view.detail).toEqual([
      { text: "in its session" },
      { text: "40aafec7", mono: true, session: id },
    ]);
  });

  test("Codex's reply wrapped as JSON in a text block reads as Polaris's reply", () => {
    const inner = JSON.stringify({
      content: [
        {
          type: "text",
          text: "E-TARGET: Task P1 has no active worker\nFix: Choose an active peer from status.",
        },
      ],
    });

    const view = call(
      "polaris.message",
      '{"to":"P1","text":"hi"}',
      { json: JSON.stringify({ content: [{ type: "text", text: inner }] }) },
      "failed"
    );

    expect(line(view)).toBe("Didn't message P1 no active worker");
  });

  test.each([
    [
      "logbook_read",
      '{"task":"B2"}',
      "Logbook · B2 · cursor 812\nEntries (3):\nNext: pass since: 812",
      "Read B2's logbook",
      "3 entries",
    ],
    [
      "daemon_logs",
      '{"lines":40,"stream":"stderr"}',
      "boot\nNext: Inspect.",
      "Read the daemon's logs last 40 lines · stderr",
      null,
    ],
    [
      "query",
      '{"source":"app","sql":"select 1"}',
      "1 row · 4 ms · query q_0a1b2c3d",
      "Queried app select 1",
      "1 row · 4 ms",
    ],
    [
      "settings",
      '{"verb":"get","key":"constellation.inspector"}',
      '{"key":"constellation.inspector"}',
      "Read the setting constellation.inspector",
      null,
    ],
    [
      "traces",
      '{"status":"error"}',
      "All turns · 12 traces",
      "Listed traces errors only",
      "12 traces",
    ],
    [
      "send_request",
      '{"method":"POST","url":"http://localhost:3000/api"}',
      "HTTP 201 Created · 34 ms",
      "Sent POST http://localhost:3000/api",
      "201 Created · 34 ms",
    ],
  ])("%s has its own row, its reply's ids in Show raw", (tool, input, text, expected, caption) => {
    const view = call(`mcp__polaris__${tool}`, input, { text });

    expect(line(view)).toBe(expected);
    expect(view.caption).toBe(caption);
    expect(view.reply).toBeNull();
  });

  test("sessions' start opens the session it started, by title, never its id", () => {
    const id = "session_5653255b-b633-40b5-a536-4addd0e1f2a3";

    const view = call("mcp__polaris__sessions", '{"verb":"start","prompt":"Fix the flaky test"}', {
      text: `Session ${id}: start accepted.`,
    });

    expect(line(view)).toBe("Started a session “Fix the flaky test”");
    expect(view.sessions).toEqual([{ id, title: null }]);
    expect(view.reply).toBeNull();
  });

  test("session_control opens the session it started or messaged (ENG-1237)", () => {
    const id = "session_5653255b-b633-40b5-a536-4addd0e1f2a3";

    const started = call(
      "mcp__polaris__session_control",
      '{"verb":"start","prompt":"Fix the flaky test"}',
      {
        text: `Session ${id} (codex · default model · supervised) is starting in ~/code/app.\nNext: Read its reply with read_history {session: "${id}"} once its Turn ends.`,
      }
    );

    expect(line(started)).toBe("Started a session “Fix the flaky test”");
    expect(started.sessions).toEqual([{ id, title: null }]);

    const sent = call(
      "mcp__polaris__session_control",
      `{"verb":"send","sessionId":"${id}","prompt":"Finish up."}`,
      { text: `Session ${id}: your message started a Turn.` }
    );

    expect(sent.sessions).toEqual([{ id, title: null }]);
  });

  test("sweep_start with importPath reads as an import, with its counts (ENG-1237)", () => {
    const view = call("mcp__polaris__sweep_start", '{"importPath":"scans/semgrep.sarif"}', {
      text: "Imported as Sweep S-1 (imported from Semgrep OSS 1.90.0): 3 new, 1 found again, 2 results skipped (not a failure, or no location), 0 no longer found.",
    });

    expect(line(view)).toBe("Imported findings from scans/semgrep.sarif");
    expect(view.caption).toBe("3 new · 1 found again");
  });

  test.each([
    ['{"harness":"codex"}', "Set constellation.inspector to Codex"],
    [
      '{"harness":"codex","model":"gpt-6.1-sol"}',
      "Set constellation.inspector to Codex · gpt-6.1-sol",
    ],
    ["true", "Set constellation.inspector to on"],
    [
      '{"harness":"codex","limits":{"turns":3}}',
      "Set constellation.inspector to harness, limits set",
    ],
    [
      '{"6f1c2b9e-4d3a-4e8b-9c7d-1a2b3c4d5e6f":{"kind":"on-archive"},"0a9b8c7d-6e5f-4a3b-8c2d-1e0f9a8b7c6d":{"kind":"never"}}',
      "Set attachments.workspaces to 2 workspaces set",
    ],
    ['{"9f8e7d6c5b4a39281706f5e4d3c2b1a0":{"on":true}}', "Set harness.overrides to 1 entry set"],
  ])("a setting's value reads in words, never JSON (%s)", (value, expected) => {
    const key = expected.split(" ")[1] ?? "";

    const view = call("mcp__polaris__settings", `{"verb":"set","key":"${key}","value":${value}}`, {
      text: value,
    });

    expect(line(view)).toBe(expected);
  });

  test.each([
    [
      "E-MERGE-CONFLICT: Merging polaris/0b1e/G-x at 3f9c2e1 into lucas/eng-1127-usability conflicts in DESIGN.md; nothing was merged\nFix: Send it back with mergeConflictBase lucas/eng-1127-usability so the worker merges lucas/eng-1127-usability first, or merge it into lucas/eng-1127-usability yourself, then accept with mergedHead 3f9c2e1.",
      "Send it back to merge the lead branch first, or merge it yourself and accept again",
    ],
    [
      "E-SESSION: This call isn't inside a Turn\nFix: Call send_request from within a turn.",
      "Make this request from inside a turn",
    ],
    [
      "E-CLAIM-HEAD: The Claim names polaris/665690aa/F4-rows at 2f187da; polaris/665690aa/F4-rows is at 9c1e0b4\nFix: Claim branch polaris/665690aa/F4-rows with head 9c1e0b4d2a7f3e6b1c8d5a4f0e9b2c7d6a3f1e8b (or an unambiguous prefix of it) once it holds your work.",
      "Commit your work, then claim the branch's current head",
    ],
    [
      "E-LEAD-BRANCH: The lead branch lucas/eng-1127-usability no longer exists\nFix: Recreate lucas/eng-1127-usability at the integrated work, then accept again.",
      "Recreate the lead branch at the integrated work, then accept again",
    ],
    [
      "E-INPUT: Invalid input for review: action.reason is missing; expected a string.\nFix: Add action.reason: a string. The tool's input schema lists every field.",
      "Add action.reason: a string.",
    ],
    [
      "E-REVISION: Attempt changed\nFix: Review the Claim at 9c1e0b4d2a7f3e6b1c8d5a4f0e9b2c7d6a3f1e8b, then retry with revision 7.",
      "Review the current claim, then retry",
    ],
    [
      "E-TRACE-NONE: No traces have reached this checkout\nFix: Set up tracing in Traces (⌘5). Export to http://127.0.0.1:4318/otlp/9f2c.",
      "Set up tracing in Traces",
    ],
    [
      "E-TRACE-OFF: Tracing is off on this host\nFix: Check Traces (⌘5) on the host and retry.",
      "Check Traces on the host and retry.",
    ],
    ["E-NEW: Something\nFix: Call some_new_tool { a, b } again.", null],
    ["E-NEW: Something\nFix: Switch to release/2026-12 and retry.", null],
  ])("a refusal's fix reads in words, without tool names or branches (%#)", (text, fix) => {
    const view = call("mcp__polaris__review", "{}", { text }, "failed");

    expect(view.refusal?.fix ?? null).toBe(fix);
    expect(view.refusal?.message).not.toMatch(/polaris\/|lucas\/|[0-9a-f]{40}/);
  });

  test.each([
    [
      "E-INPUT: Invalid input for vulnerability_record: places[0].file is missing; expected a string.",
      "places[0].file is missing; expected a string",
    ],
    [
      "E-INPUT: Invalid input for sessions: cwd is in no Workspace or Worktree on this Host.",
      "cwd is in no Workspace or Worktree on this Host",
    ],
    ["E-INPUT: Invalid input for plan", "the input didn't match the tool's schema"],
    [
      "E-REFERENCE: session Fix the flaky test is unknown or ambiguous",
      "no session, or more than one, has that name",
    ],
  ])("a refusal names what was wrong, never the tool (%#)", (text, detail) => {
    const view = call(
      "mcp__polaris__sessions",
      "{}",
      { text: `${text}\nFix: Read the field.` },
      "failed"
    );

    expect(view.detail).toEqual([{ text: detail }]);
    expect(view.refusal?.message).not.toMatch(/vulnerability_record|Invalid input for/);
  });
});
