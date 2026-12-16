import { describe, expect, test } from "bun:test";
import { paperConstellation } from "../constellation/output/paper.testing.ts";
import { type DigestLedger, ledgerFrom } from "../constellation/useConstellation.ts";
import {
  type DigestCardModel,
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
});

describe("a worker's transcript", () => {
  const started = (id: string) =>
    source.constellation.attempts.find((a) => a.id === id)?.startedAt ?? "";

  const turns = (attemptId: string) => [
    { id: "before", startedAt: "2026-12-15T09:00:00.000Z" },
    { id: "brief", startedAt: started(attemptId) },
    { id: "later", startedAt: "2026-12-15T11:59:00.000Z" },
  ];

  const brief = (sessionId: string, attemptId: string) => {
    const cards = transcriptCards(
      source,
      ledger([]),
      { role: "worker", sessionId, leadTitle: "Hosts lead" },
      turns(attemptId),
      []
    );

    expect([...cards.prompts.keys()]).toEqual(["brief"]);
    const card = cards.prompts.get("brief");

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
});
