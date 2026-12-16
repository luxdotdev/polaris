import { expect, mock, test } from "bun:test";
import * as React from "react";
import { expand, mockNative, texts } from "../../settings/telemetry/render.testing.ts";
import { outputView } from "./model.ts";
import { paperConstellation } from "./paper.testing.ts";

mockNative();

void mock.module("../../motion/index.ts", () => ({ haptics: { approve: () => undefined } }));

void mock.module("react", () => ({ ...React, memo: <T>(component: T) => component }));

void mock.module("../claim.tsx", () => ({ HandedClaimActions: "HandedClaimActions" }));

void mock.module("../glyphs.tsx", () => ({ GroupGlyph: "GroupGlyph", TaskGlyph: "TaskGlyph" }));

void mock.module("./ask.tsx", () => ({ AskSlot: "AskSlot" }));

const { RowView } = await import("./rows.tsx");

test("compact Output shows the waiting gate's dependency in words, not just a glyph", () => {
  const now = Date.parse("2026-12-15T14:00:00Z");
  const lead = { role: "lead", sessionId: "lead", taskId: null } as const;
  const view = outputView(paperConstellation(now), lead, null, now);
  const row = view.rows.find((item) => item.kind === "task" && item.id === "C4");

  if (row?.kind !== "task") throw new Error("missing gate C4");

  const tree = React.createElement(RowView, {
    kind: "task",
    edge: null,
    row,
    open: false,
    narrow: true,
    onOpen: () => undefined,
    claim: null,
    details: [],
    verdicts: null,
    ask: null,
    here: false,
    onAnswer: null,
    onOpenSession: null,
  });

  expect(texts(expand(tree))).toContain("after C3");
});
