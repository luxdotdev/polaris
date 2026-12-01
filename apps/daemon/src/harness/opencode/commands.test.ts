import { afterEach, describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { type Listed, slashCommandOf } from "./commands.ts";
import { makeOpenCodeDriver } from "./OpenCodeDriver.ts";
import { FAKE_SESSION_ID, type FakeServer, makeFakeServer } from "./testing/FakeServer.ts";
import {
  CWD,
  onCleanup,
  promptOf,
  stopFakes,
  turnInput,
  withSession,
} from "./testing/FakeServer.ts";

afterEach(stopFakes);

const LISTED = {
  commands: [
    { name: "ship", description: "Ship it" },
    { name: "init" },
    { name: "compact", description: "OpenCode's own" },
  ],
  skills: [
    { id: "tidy", name: "Tidy Up", description: "Tidies" },
    { id: "ship", name: "Ship", description: "Hidden by the command of its name" },
  ],
} satisfies Listed;

const withCommands = (fake: FakeServer) => {
  fake.respond("GET /api/command", () => ({ location: { directory: CWD }, data: LISTED.commands }));
  fake.respond("GET /api/skill", () => ({ location: { directory: CWD }, data: LISTED.skills }));
};

const BASE = `/api/session/${FAKE_SESSION_ID}`;

/** Sends `prompt` as a Turn; returns what the fake received. */
const sendIn = (prompt: string) =>
  withSession(({ session }) => session.sendTurn(turnInput("turn-1", prompt)), {
    setup: withCommands,
  });

describe("OpenCode's commands and Skills", () => {
  test("listed for the directory after /compact: Skills by id, then commands, by name", async () => {
    const fake = makeFakeServer();
    onCleanup(fake.stop);
    withCommands(fake);

    const listed = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const driver = yield* makeOpenCodeDriver({
            opencodePath: () => null,
            server: fake.asServer(),
          });

          return yield* driver.listCommands?.(CWD) ?? Effect.succeed([]);
        })
      )
    );

    expect(fake.sent("GET /api/command")[0]?.directory).toBe(CWD);
    expect(fake.sent("GET /api/skill")[0]?.directory).toBe(CWD);
    expect(listed.map((c) => [c.name, c.kind, c.description, c.run])).toEqual([
      ["compact", "command", "Summarize the conversation to free up context", "harness"],
      ["tidy", "skill", "Tidies", "text"],
      ["init", "command", "", "text"],
      ["ship", "command", "Ship it", "text"],
    ]);
  });

  test("a prompt names a command or a Skill only as `/name`, at the start; a command wins", () => {
    expect(slashCommandOf(" /ship main now", LISTED)).toEqual({
      type: "command",
      name: "ship",
      text: "main now",
    });
    expect(slashCommandOf("/tidy", LISTED)).toEqual({ type: "skill", id: "tidy", text: "" });
    expect(slashCommandOf("/nope", LISTED)).toBeNull();
    expect(slashCommandOf("please /ship", LISTED)).toBeNull();
  });

  test("a Turn naming a command runs it through /command", async () => {
    const { fake } = await sendIn("/ship main");

    expect(fake.sent(`POST ${BASE}/command`)[0]?.body).toEqual({ name: "ship", text: "main" });
    expect(fake.sent(`POST ${BASE}/prompt`)).toHaveLength(0);
  });

  test("a Turn naming a Skill is a prompt with that Skill attached", async () => {
    const { fake } = await sendIn("/tidy the imports");

    expect(promptOf(fake.sent(`POST ${BASE}/prompt`)[0]?.body)).toEqual({
      minted: true,
      text: "the imports",
      skills: [{ id: "tidy" }],
    });
    expect(fake.sent(`POST ${BASE}/command`)).toHaveLength(0);
  });

  test("a command OpenCode refuses fails to send and leaves no Turn behind", async () => {
    const { result, fake } = await withSession(
      ({ session }) =>
        Effect.gen(function* () {
          const refused = yield* Effect.flip(session.sendTurn(turnInput("turn-1", "/ship main")));
          yield* session.sendTurn(turnInput("turn-2", "hello"));

          return refused;
        }),
      {
        setup: (fake) => {
          withCommands(fake);
          fake.respond(
            `POST ${BASE}/command`,
            () => new Response("CommandNotFoundError", { status: 404 })
          );
        },
      }
    );

    expect(result.message).toContain("CommandNotFoundError");
    expect(fake.sent(`POST ${BASE}/prompt`)).toHaveLength(1);
  });

  test("any other prompt, slash or not, is sent as text without listing commands", async () => {
    const slashed = await sendIn("/etc/hosts is broken");
    expect(slashed.fake.sent(`POST ${BASE}/prompt`)[0]?.body).toMatchObject({
      text: "/etc/hosts is broken",
    });
    expect(slashed.fake.sent(`POST ${BASE}/command`)).toHaveLength(0);

    const plain = await sendIn("ship it");
    expect(plain.fake.sent("GET /api/command")).toHaveLength(0);
  });
});
