import { AttemptId, StallAudit, TaskId } from "@polaris/protocol";
import { describe, expect, test } from "bun:test";
import { paperConstellation } from "../constellation/output/paper.testing.ts";
import { type DigestLedger, ledgerFrom } from "../constellation/useConstellation.ts";
import {
  briefFold,
  type CardTurn,
  type DigestCardModel,
  foldOnClaim,
  type PromptCard,
  STEERED_DIGEST_OPENING,
  transcriptCards,
} from "./constellationCards.ts";
import { blockedB3, digestOf, settledC3 } from "./digests.testing.ts";

const now = Date.parse("2026-12-15T12:00:00Z");

const source = paperConstellation(now);

const ledger = (digests: DigestLedger["digests"]): DigestLedger =>
  ledgerFrom({ digests, constellation: source.constellation, proposals: [] });

const text = (card: DigestCardModel) =>
  card.lines.map((l) => [l.taskId, l.glyph, l.spans.map((s) => s.text).join("")]);

const digestIn = (card: PromptCard | undefined) => {
  if (card?.kind !== "digest") throw new Error("not a digest card");

  return card.card;
};

describe("a Lead's transcript", () => {
  test("a digest Turn's prompt is an update card, one line per notification", () => {
    const cards = transcriptCards(
      source,
      ledger([digestOf("t1", [settledC3, blockedB3])]),
      { role: "lead" },
      [],
      []
    );

    const card = digestIn(cards.prompts.get("t1"));

    expect(card.name).toBe("Hosts in Settings");
    expect(card.count).toBe("2 updates sent to the lead");
    expect(text(card)).toEqual([
      ["C3", "review", "claimed 4c19e2a"],
      ["B3", "blocked", "blocked by A3 Needs the host list contract"],
    ]);
  });

  test("a steered digest takes the place of its steer, not the Turn's prompt", () => {
    const steered = digestOf("t3", [blockedB3], true);

    const steers = [
      { key: "t3:i1", turnId: "t3", text: "Look at the relay too" },
      { key: "t3:i2", turnId: "t3", text: `${STEERED_DIGEST_OPENING}\n\nB3 is blocked.` },
    ];

    const cards = transcriptCards(source, ledger([steered]), { role: "lead" }, [], steers);

    expect(cards.prompts.has("t3")).toBe(false);
    expect([...cards.steers.keys()]).toEqual(["t3:i2"]);
    expect(cards.steers.get("t3:i2")?.count).toBe("1 update sent to the lead");
  });

  const stalled = new StallAudit({
    key: "stalled",
    working: [TaskId.make("C3")],
    gates: [TaskId.make("G1")],
    lead: true,
    slots: [AttemptId.make("B3-a2")],
  });

  const STALLED = [
    ["B3", "waiting", "stalled · holds a slot, no turn yet"],
    ["C3", "waiting", "waiting, not working"],
    ["G1", "waiting", "ready, not dispatched"],
    [null, "waiting", "nothing in flight"],
  ];

  test("a stall audit's lines follow the digest's notifications, or stand alone (ENG-1684)", () => {
    const digests = [
      digestOf("audit", [], false, stalled),
      digestOf("mixed", [settledC3], false, stalled),
    ];

    const cards = transcriptCards(source, ledger(digests), { role: "lead" }, [], []);
    const [alone, mixed] = ["audit", "mixed"].map((id) => digestIn(cards.prompts.get(id)));

    expect(alone?.count).toBe("4 updates sent to the lead");
    expect(alone === undefined ? [] : text(alone)).toEqual(STALLED);
    expect(mixed?.count).toBe("5 updates sent to the lead");
    expect(mixed === undefined ? [] : text(mixed)).toEqual([
      ["C3", "review", "claimed 4c19e2a"],
      ...STALLED,
    ]);
  });

  test("a digest with nothing to list keeps its prompt, or its steer", () => {
    const steers = [{ key: "t3:i1", turnId: "t3", text: `${STEERED_DIGEST_OPENING}\nStalled.` }];

    const cards = transcriptCards(
      source,
      ledger([digestOf("t1", []), digestOf("t3", [], true)]),
      { role: "lead" },
      [],
      steers
    );

    expect([cards.prompts.size, cards.steers.size]).toEqual([0, 0]);
  });

  test("a steered digest's stall audit is on the card in its steer's place", () => {
    const steers = [{ key: "t3:i1", turnId: "t3", text: `${STEERED_DIGEST_OPENING}\nStalled.` }];

    const cards = transcriptCards(
      source,
      ledger([digestOf("t3", [], true, stalled)]),
      { role: "lead" },
      [],
      steers
    );

    expect(cards.steers.get("t3:i1")?.lines.map((l) => l.taskId)).toEqual(["B3", "C3", "G1", null]);
  });

  test("each digest steer takes its own digest; one whose digest hasn't arrived stays", () => {
    const steers = [
      { key: "t3:i1", turnId: "t3", text: `${STEERED_DIGEST_OPENING}\n\nC3 claimed.` },
      { key: "t3:i2", turnId: "t3", text: `${STEERED_DIGEST_OPENING}\n\nB3 is blocked.` },
    ];

    const one = transcriptCards(
      source,
      ledger([digestOf("t3", [settledC3], true)]),
      { role: "lead" },
      [],
      steers
    );

    expect([...one.steers.keys()]).toEqual(["t3:i1"]);
  });
});

describe("a worker's transcript", () => {
  const started = (id: string) =>
    source.constellation.attempts.find((a) => a.id === id)?.startedAt ?? "";

  const turn = (id: string, index: number, startedAt: string): CardTurn => ({
    id,
    index,
    startedAt,
    prompt: "",
  });

  const turns = (attemptId: string) => [
    turn("before", 40, "2026-12-15T09:00:00.000Z"),
    turn(`${attemptId}:start`, 41, started(attemptId)),
    turn("later", 42, "2026-12-15T11:59:00.000Z"),
  ];

  const workerCards = (page: ReadonlyArray<CardTurn>) =>
    transcriptCards(
      source,
      ledger([]),
      { role: "worker", sessionId: "A3-worker", leadTitle: "Hosts lead" },
      page,
      []
    );

  const brief = (sessionId: string, attemptId: string) => {
    const cards = transcriptCards(
      source,
      ledger([]),
      { role: "worker", sessionId, leadTitle: "Hosts lead" },
      turns(attemptId),
      []
    );

    expect([...cards.prompts.keys()]).toEqual([`${attemptId}:start`]);
    const card = cards.prompts.get(`${attemptId}:start`);

    if (card?.kind !== "brief") throw new Error("not a brief card");

    return card.card;
  };

  test("the first Turn of its Attempt is the Brief card, folded once it has claimed", () => {
    const card = brief("C3-worker", "C3-a1");

    expect([card.leadTitle, card.taskId, card.branch, card.folded]).toEqual([
      "Hosts lead",
      "C3",
      "C3 ← main",
      true,
    ]);
  });

  test("a worker still working sees its brief open", () => {
    expect(brief("A3-worker", "A3-a1").folded).toBe(false);
  });

  test("the assignment Turn is matched by id, on a partial or a complete page, whatever the clocks say", () => {
    const at = started("A3-a1");
    const skewed = "2026-12-15T00:00:00.000Z";
    const other = [turn("follow-up-1", 1, at), turn("follow-up-2", 2, skewed)];

    // A Worker clock trailing the Lead's stamps the assignment before the Attempt's start.
    const complete = [turn("A3-a1:start", 0, skewed), ...other];
    const partial = [turn("A3-a1:start", 3, skewed), turn("follow-up-3", 4, at)];

    expect([...workerCards(complete).prompts.keys()]).toEqual(["A3-a1:start"]);
    expect([...workerCards(partial).prompts.keys()]).toEqual(["A3-a1:start"]);
  });

  test("no card when the assignment Turn isn't loaded, however the clocks fall", () => {
    const at = started("A3-a1");
    const page = [turn("other-1", 1, at), turn("other-2", 2, "2026-12-16T00:00:00.000Z")];

    expect(workerCards(page).prompts.size).toBe(0);
  });
});

describe("the Brief's fold", () => {
  test("a Claim arriving folds it; unfolding it afterwards stands", () => {
    const open = briefFold(false);
    const claimed = foldOnClaim(open, true);

    expect(claimed.folded).toBe(true);

    const expanded = { ...claimed, folded: false };

    expect(foldOnClaim(expanded, true)).toBe(expanded);
  });

  test("a Brief folded by hand before its Claim stays folded", () => {
    expect(foldOnClaim({ folded: true, claimed: false }, true).folded).toBe(true);
  });
});
