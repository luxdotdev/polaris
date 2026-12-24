/** "Fork a turn" on the mounted New session (ENG-1668), through the screen's own callbacks. */
import { expect, test } from "bun:test";
import { Command, decideDeviceAccess, ModelId, SessionId, TurnId } from "@polaris/protocol";
import { Handoff } from "../thread/handoff.ts";
import { type ForkTurn, ForkView } from "./forkSource.ts";
import {
  cardsOf,
  fakeApi,
  type FakeScript,
  forkable,
  host,
  open,
  READY,
  startedWith,
  typeAndSend,
} from "./mounted.testing.ts";
import type { SheetHost } from "./model.ts";
import { forkStart, handoffOf, Unsent } from "./sendFork.ts";

const turnNumbered = (number: number): ForkTurn => ({
  turnId: TurnId.make(`t-${number}`),
  number,
  prompt: `prompt ${number}`,
  checkpointed: true,
});

const TURNS = [turnNumbered(2), turnNumbered(1)];

const forks = (hostId: string): SheetHost => ({
  ...host(hostId),
  forkable: [forkable(hostId, "on-codex", "codex"), forkable(hostId, "on-claude", "claude")],
});

/** New session on `hostId` with Fork a turn chosen; `pick` picks a session and lists its Turns. */
const forking = async (hostId: string, script: Partial<FakeScript> = {}, keepsUnsent = true) => {
  const fake = fakeApi({ availability: async () => READY, ...script });
  const heard: Array<string> = [];
  const unsent: Array<Unsent> = [];

  const screen = open({
    hosts: () => [forks(hostId)],
    api: () => fake.api,
    heard,
    unsent,
    keepsUnsent,
  });

  await screen.settle();
  screen.current().session.fork.choose();
  await screen.settle();

  const pick = async (id: string) => {
    screen.current().session.fork.pickSession(forkable(hostId, id, id.replace("on-", "")));
    await screen.settle();
    fake.following.get(`${hostId}/${id}`)?.({ kind: "ready", value: TURNS });
    await screen.settle();
  };

  return { fake, heard, unsent, screen, pick };
};

test("a picked Turn forks on its session's Harness, then the prompt goes as its first Turn", async () => {
  const { fake, heard, screen, pick } = await forking("fork-sends");

  await pick("on-codex");
  screen.current().session.fork.pickTurn(TurnId.make("t-1"));
  await screen.settle();
  await typeAndSend(screen);

  const [fork, prompt] = fake.started;

  if (!Command.guards.ForkSession(fork)) throw new Error("the fork goes first");

  if (!Command.guards.SendTurn(prompt)) throw new Error("then its prompt");
  expect([String(fork.fromSessionId), String(fork.fromTurnId), fork.harness]).toEqual([
    "on-codex",
    "t-1",
    "codex",
  ]);
  expect([prompt.sessionId, prompt.prompt]).toEqual([fork.sessionId, "Fix the relay"]);
  expect(new Set(fake.ids).size).toBe(2);
  expect(heard).toHaveLength(1);
  // Every command it sends is one a Linked Device may send.
  expect(fake.started.map((c) => decideDeviceAccess("dispatch", c._tag, c))).toEqual([null, null]);
});

test("a fork says its Daybreak is off, or its parent's stays on; an older Host isn't told", () => {
  const view = ForkView.Ready({ session: forkable("h", "p", "codex"), turn: turnNumbered(1) });
  const off = { model: ModelId.make("gpt"), effort: null, daybreak: false };
  const id = SessionId.make("f");

  expect(forkStart(view, id, off, ["session.daybreak"])).toHaveProperty("daybreak", false);
  expect(forkStart(view, id, off, [])).not.toHaveProperty("daybreak");
});

test("a fork needs no prompt, and sends none", async () => {
  const { fake, screen, pick } = await forking("fork-bare");

  await pick("on-claude");
  expect(screen.current().session.why).toBeNull();
  await screen.current().session.send();

  expect(fake.started.map((c) => c._tag)).toEqual(["ForkSession"]);
});

test("without a Turn nothing is sent, however full the prompt", async () => {
  const { fake, screen } = await forking("fork-unpicked");

  await typeAndSend(screen);

  expect(screen.current().session.why).toBe("Choose a turn to fork");
  expect(fake.started).toEqual([]);
});

test("a refused prompt opens the fork with it in the composer; a refused fork stays here", async () => {
  const unsent = await forking("fork-unsent", { refuse: ["SendTurn"] });

  await unsent.pick("on-claude");
  await typeAndSend(unsent.screen);
  await unsent.screen.settle();

  const [fork] = unsent.fake.started;
  const id = fork !== undefined && Command.guards.ForkSession(fork) ? fork.sessionId : "";

  expect(unsent.fake.drafts).toEqual([`${id}: Fix the relay`]);
  expect(unsent.heard).toEqual(["unsent Refused", `started fork-unsent/${id}`]);
  expect(unsent.screen.current().session.draft.text).toBe("");

  const refused = await forking("fork-refused", { refuse: ["ForkSession"] });

  await refused.pick("on-claude");
  await typeAndSend(refused.screen);
  await refused.screen.settle();
  await refused.screen.current().session.send();

  expect(refused.heard).toEqual([]);
  expect(refused.screen.current().session.error).toBe("Couldn't fork: refused");
  // The same fork again is the same command, so a lost answer never makes two.
  expect(refused.fake.started.map((c) => c._tag)).toEqual(["ForkSession", "ForkSession"]);
  expect(new Set(refused.fake.ids).size).toBe(1);
});

test("a prompt whose answer was lost goes to the fork's thread under its own command id", async () => {
  const lost = await forking("fork-lost", { drop: ["SendTurn"] });

  await lost.pick("on-claude");
  await typeAndSend(lost.screen);
  await lost.screen.settle();

  const [, prompt] = lost.fake.started;
  const [, commandId] = lost.fake.ids;

  if (prompt === undefined || commandId === undefined) throw new Error("the prompt was never sent");
  // The Host may have run it: as a draft it would go again as a new command, and run twice.
  expect(lost.fake.drafts).toEqual([]);
  expect(lost.unsent).toEqual([
    Unsent.Lost({ text: "Fix the relay", attachments: [], command: prompt, commandId }),
  ]);
  expect(lost.screen.current().session.draft.text).toBe("");
});

test("a lost prompt this phone couldn't keep for the fork's thread stays in New session (ENG-1798)", async () => {
  const { heard, screen, pick } = await forking("fork-unkept", { drop: ["SendTurn"] }, false);

  await pick("on-claude");
  await typeAndSend(screen);
  await screen.settle();

  expect(heard.map((line) => line.split("/")[0])).toEqual(["unsent Lost", "started fork-unkept"]);
  expect(screen.current().session.draft.text).toBe("Fix the relay");
});

test("a prompt neither sent nor saved on the Host stays in New session", async () => {
  const { heard, screen, pick } = await forking("fork-dropped", {
    refuse: ["SendTurn"],
    refuseDraft: true,
  });

  await pick("on-claude");
  await typeAndSend(screen);
  await screen.settle();

  expect(heard).toHaveLength(2);
  expect(screen.current().session.draft.text).toBe("Fix the relay");
});

test("a Harness card leaves the fork for that Harness's own start", async () => {
  const { fake, screen, pick } = await forking("fork-left");

  await pick("on-codex");
  expect(screen.current().session.choice.harness).toBe("codex");
  screen.current().session.choice.setHarness("claude");
  await screen.settle();
  expect(fake.following.size).toBe(0);
  await typeAndSend(screen);

  expect(startedWith(fake.started[0])).toMatchObject({ harness: "claude" });
});

test("another session's Turns load afresh, and its late answer never shows for the first", async () => {
  const { fake, screen, pick } = await forking("fork-switch");

  await pick("on-codex");
  const late = fake.following.get("fork-switch/on-codex");

  screen.current().session.fork.pickSession(forkable("fork-switch", "on-claude", "claude"));
  await screen.settle();
  late?.({ kind: "ready", value: TURNS });
  await screen.settle();

  expect(screen.current().session.why).toBe("Loading turns…");
});

test("the card shows only where the Host can fork, and alone reads as chosen", async () => {
  const cards = (screen: ReturnType<typeof open>) =>
    cardsOf(screen.current().session).map((e) => [e.props.testID, e.props.selected]);

  const fake = fakeApi({ availability: async () => READY });
  const plain = open({ hosts: () => [host("no-fork")], api: () => fake.api });

  await plain.settle();
  expect(cards(plain).map(([id]) => id)).not.toContain("harness-fork");

  const { screen } = await forking("fork-card");

  expect(cards(screen).filter(([, selected]) => selected === true)).toEqual([
    ["harness-fork", true],
  ]);
});

test("the notice says why, and where the prompt and files are", () => {
  const notice = (reason: string, kept: boolean, attachments: number) =>
    handoffOf(Unsent.Refused({ reason, kept, attachments }));

  expect(notice("the host is busy", true, 0)).toEqual(
    Handoff.Notice({
      text: "Couldn't send the prompt: the host is busy. Your prompt is in the composer.",
    })
  );
  expect(notice("Too long.", false, 2)).toEqual(
    Handoff.Notice({
      text: "Couldn't send the prompt: Too long. Your prompt is still in New session. Attach the files again.",
    })
  );
});
