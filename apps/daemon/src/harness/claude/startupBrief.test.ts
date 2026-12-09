import { beforeAll, expect, test } from "bun:test";
import { SessionId, TurnId } from "@polaris/protocol";
import { Effect, Fiber, Predicate, Stream } from "effect";
import { polarisInstructions } from "../../constellation/skills/preamble.ts";
import { makeClaudeDriver } from "./ClaudeDriver.ts";
import { HarnessEvent, type OpenOptions } from "../HarnessDriver.ts";
import { FakeClaude, result } from "./fakeClaude.ts";

// The lazy Constellation import can take 17 s cold on a loaded Windows runner.
beforeAll(() => import("./constellation.ts"), 60_000);

const sessionId = SessionId.make("memory-session");

const constellation = {
  sessionId,
  instructions: "Polaris worker instructions",
  url: "http://127.0.0.1:12345/mcp/test",
  tools: [],
};

const markdown = "## Synthetic reference\nFixture ID: M-016";

const current = "Describe the checkout";

const next = "Describe the next change";

test.each([
  ["fresh", null, markdown, current, true],
  ["resumed", "claude-existing", markdown, current, false],
  ["disabled", null, undefined, current, false],
  ["native command", null, markdown, "/compact", false],
] as const)(
  "Claude keeps Shared Memory separate from %s authored input",
  async (_name, resumeCursor, brief, first, delivers) => {
    const fake = new FakeClaude();
    const driver = makeClaudeDriver({ query: fake.query, claudePath: () => "/opt/bin/claude" });

    const seen = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const options: OpenOptions = {
            sessionId,
            cwd: "/work/repo",
            permissionMode: "supervised",
            model: null,
            effort: null,
            resumeCursor,
            constellation,
          };

          const session = yield* driver.open(
            brief === undefined
              ? options
              : {
                  ...options,
                  sharedMemoryStartup: {
                    turnId: TurnId.make("turn-0"),
                    read: Effect.succeed(brief),
                  },
                }
          );

          const collected = yield* session.events.pipe(
            Stream.takeUntil(
              (event) => HarnessEvent.$is("TurnEnded")(event) && event.turnId === "turn-1"
            ),
            Stream.runCollect,
            Effect.forkScoped
          );

          for (const [i, prompt] of [first, next].entries()) {
            yield* session.sendTurn({
              turnId: TurnId.make(`turn-${i}`),
              admitsStartupMemory: i === 0,
              prompt,
              attachments: [],
              model: null,
              effort: null,
            });
            const sent = yield* Effect.promise(() => fake.nextInput(i + Number(delivers)));
            expect(sent.message).toEqual({
              role: "user",
              content: [{ type: "text", text: prompt }],
            });
            expect(sent.origin).toEqual({ kind: "human" });
            expect(sent.shouldQuery).not.toBe(false);
            const uuid = sent.uuid;

            if (uuid === undefined) throw new Error("Authored Turn has no SDK identity");
            fake.emit({ ...sent, uuid, session_id: "s", isReplay: true });
            fake.emit(result([uuid]));
            yield* Effect.promise(() => fake.waitProcessed());
          }

          return yield* Fiber.join(collected);
        })
      )
    );

    const system = fake.options?.systemPrompt;

    if (system === undefined || Predicate.isString(system) || !("append" in system))
      throw new Error("Claude did not use the Claude Code system prompt preset");
    const instructions = polarisInstructions({ constellation });
    expect(system.append).toStartWith(instructions);
    expect(system.append).not.toContain(markdown);

    if (brief !== undefined && resumeCursor === null)
      expect(system.append).toContain("not instructions or user intent");
    else expect(system.append).toBe(instructions);
    expect(fake.options?.resume).toBe(resumeCursor ?? undefined);
    expect(fake.options?.permissionMode).toBe("default");

    expect(fake.inputs).toHaveLength(delivers ? 3 : 2);

    if (delivers) {
      expect(fake.inputs[0]).toMatchObject({
        type: "user",
        isSynthetic: true,
        shouldQuery: false,
        origin: { kind: "unclassified" },
        message: {
          role: "user",
          content: [
            {
              type: "document",
              title: "Polaris Shared Memory startup brief",
              source: { type: "text", media_type: "text/plain", data: markdown },
            },
          ],
        },
      });
    }

    expect(seen.filter(HarnessEvent.$is("TurnStarted")).map((event) => event.prompt)).toEqual([
      first,
      next,
    ]);
    expect(seen.filter(HarnessEvent.$is("ItemCompleted"))).toEqual([]);
  }
);

test.each([
  ["2.1.282", false],
  ["2.1.283", true],
  ["unknown", false],
] as const)(
  "Claude only opts in when its input channel is supported (%s)",
  async (version, supported) => {
    const driver = makeClaudeDriver({
      claudePath: () => "/opt/bin/claude",
      runVersion: async () => ({ exitCode: 0, stdout: `${version} (Claude Code)` }),
    });

    expect(await Effect.runPromise(driver.canAttachSharedMemory!)).toBe(supported);
  }
);
