"use client";

import { Button, cn, EditorIcon, Kbd, SegmentedControl } from "@polaris/ui";
import { type KeyboardEvent, type ReactNode, useState } from "react";
import { Syntax } from "./editor-syntax";
import { InstrumentFigure, WellBody } from "./instrument";

type Kind = "insert" | "replace" | "jump";

/** shown → (a jump first moves the cursor: moved) → accepted; Esc dismisses. */
type Phase = "shown" | "moved" | "accepted" | "dismissed";

type SegKind = "code" | "cursor" | "ghost" | "added" | "removed" | "key";

type Seg = { readonly k: SegKind; readonly t: string };

const C = (t: string): Seg => ({ k: "code", t });

const G = (t: string): Seg => ({ k: "ghost", t });

const ADD = (t: string): Seg => ({ k: "added", t });

const DEL = (t: string): Seg => ({ k: "removed", t });

const KEY = (label = ""): Seg => ({ k: "key", t: label });

const CUR: Seg = { k: "cursor", t: "" };

const BASE = [
  "function backoff(tries: number) {",
  "  return 250 * 2 ** tries;",
  "}",
  "",
  "async function withRetry(run: Job) {",
  "  for (let i = 0; i < 5; i++) {",
  "    try { return await run(); }",
  "    catch { await sleep(backoff(i)); }",
  "  }",
  "}",
];

type Frame = { readonly cursor: number; readonly lines: Readonly<Record<number, Seg[]>> };

const TYPED = "    catch { await sleep(";

const RENAMED = [C("function backoff(tries"), CUR, C(": number) {")];

const JUMP_FROM = [C("function backoff"), CUR, C("(tries: number) {")];

/** What the editor draws per kind and phase, as `prediction/edit/decorations.ts` draws it. */
const FRAMES: Record<Kind, Partial<Record<Phase, Frame>>> = {
  insert: {
    shown: { cursor: 8, lines: { 8: [C(TYPED), CUR, G("backoff(i)); }"), KEY()] } },
    accepted: { cursor: 8, lines: { 8: [C(BASE[7] ?? ""), CUR] } },
    dismissed: { cursor: 8, lines: { 8: [C(TYPED), CUR] } },
  },
  replace: {
    shown: {
      cursor: 1,
      lines: {
        1: RENAMED,
        2: [C("  return 250 * 2 ** "), DEL("attempt"), ADD("tries"), C(";"), KEY()],
      },
    },
    accepted: { cursor: 2, lines: { 2: [C("  return 250 * 2 ** tries"), CUR, C(";")] } },
    dismissed: { cursor: 1, lines: { 1: RENAMED, 2: [C("  return 250 * 2 ** attempt;")] } },
  },
  jump: {
    shown: {
      cursor: 1,
      lines: { 1: [...JUMP_FROM, KEY("Ln 8 ↓")], 8: [C("    catch { await sleep(delay(i)); }")] },
    },
    moved: {
      cursor: 8,
      lines: { 8: [C(TYPED), CUR, DEL("delay"), ADD("backoff"), C("(i)); }"), KEY()] },
    },
    accepted: { cursor: 8, lines: { 8: [C(`${TYPED}backoff`), CUR, C("(i)); }")] } },
    dismissed: {
      cursor: 1,
      lines: { 1: JUMP_FROM, 8: [C("    catch { await sleep(delay(i)); }")] },
    },
  },
};

const SUMMARY: Record<Kind, Partial<Record<Phase, string>>> = {
  insert: {
    shown:
      "The prediction continues the line at the cursor, as faint ghost text. Tab inserts exactly the text you see.",
    accepted: "Inserted. The next prediction comes when you type again.",
    dismissed: "Dismissed with Esc. Nothing changed.",
  },
  replace: {
    shown:
      "You renamed attempt to tries on line 1. The prediction edits line 2: the old text is struck through and the new text is green. Tab applies the edit, even though the cursor is on another line.",
    accepted: "Line 2 now uses tries. Only the text that was drawn changed.",
    dismissed: "Dismissed with Esc. Line 2 still says attempt.",
  },
  jump: {
    shown:
      "You renamed delay to backoff on line 1. The next edit is on line 8, so the hint at the end of your line says where it is. The first Tab moves the cursor there.",
    moved: "The cursor is on line 8, and the edit is drawn in place. The second Tab applies it.",
    accepted:
      "Line 8 now calls backoff. Two presses of Tab fixed a line that you did not have to find.",
    dismissed: "Dismissed with Esc. The cursor stayed on line 1.",
  },
};

const STATUS: Record<Phase, string> = {
  shown: "prediction shown",
  moved: "at the edit",
  accepted: "accepted",
  dismissed: "dismissed",
};

const KEYCAP =
  "border-hairline text-text-subtle inline-flex h-4 items-center rounded-[4px] border px-[5px] font-sans text-[11px] leading-[14px] font-medium";

function Keycap({ label }: { readonly label: string }) {
  return (
    <span aria-hidden="true" className="ml-3 inline-flex items-center gap-1.5 align-middle">
      <span className={KEYCAP}>Tab</span>
      {label === "" ? null : (
        <span className="text-text-subtle font-sans text-[12px] leading-[14px]">{label}</span>
      )}
    </span>
  );
}

const draw: Record<SegKind, (t: string, after: string) => ReactNode> = {
  code: (t, after) => <Syntax text={t} after={after} />,
  cursor: () => (
    <span className="bg-text-strong -mx-px inline-block h-[15px] w-[2px] align-middle" />
  ),
  ghost: (t) => <span className="text-text-subtle">{t}</span>,
  added: (t) => <span className="text-diff-added-text">{t}</span>,
  removed: (t, after) => (
    <Syntax text={t} after={after} className="bg-diff-removed-emphasis line-through" />
  ),
  key: (t) => <Keycap label={t} />,
};

/** The text after a segment that is in the file, for the highlighter's lookahead. */
const onDisk = (segs: readonly Seg[]) =>
  segs.flatMap((seg) => (seg.k === "code" || seg.k === "removed" ? [seg.t] : [])).join("");

function Code({ frame }: { readonly frame: Frame }) {
  return (
    <ol className="min-w-max py-2 font-mono text-[11px] leading-5 @[26rem]:text-[12px]">
      {BASE.map((text, i) => {
        const n = i + 1;
        const segs = frame.lines[n] ?? [C(text)];

        return (
          <li key={n} className={cn("flex pr-4", n === frame.cursor && "bg-fill-hover")}>
            <span className="text-text-subtle tabular w-8 shrink-0 pr-3 text-right select-none">
              {n}
            </span>
            <span className="text-text-default whitespace-pre">
              {segs.map((seg, j) => (
                <span key={j}>{draw[seg.k](seg.t, onDisk(segs.slice(j + 1)))}</span>
              ))}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

const next = (kind: Kind, phase: Phase): Phase =>
  kind === "jump" && phase === "shown" ? "moved" : "accepted";

/** Tab completion's three kinds of prediction, accepted with Tab as the editor does. */
export function EditPredictions() {
  const [kind, setKind] = useState<Kind>("insert");
  const [phase, setPhase] = useState<Phase>("shown");
  const frame = FRAMES[kind][phase] ?? FRAMES[kind].shown;
  const live = phase === "shown" || phase === "moved";

  const pick = (value: Kind) => {
    setKind(value);
    setPhase("shown");
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!live) return;

    if (event.key === "Tab" && !event.shiftKey) {
      event.preventDefault();
      setPhase(next(kind, phase));
    }

    if (event.key === "Escape") setPhase("dismissed");
  };

  return (
    <InstrumentFigure
      label="Tab completion: an insertion at the cursor, an edit on another line, and a jump"
      header={{
        mark: <EditorIcon size={14} className="text-text-subtle" />,
        title: "retry.ts",
        control: (
          <SegmentedControl
            aria-label="Kind of prediction"
            variant="well"
            value={kind}
            onValueChange={pick}
            options={[
              { value: "insert", label: "Insert" },
              { value: "replace", label: "Replace" },
              { value: "jump", label: "Jump" },
            ]}
          />
        ),
      }}
      wells={[
        <div
          key="code"
          role="group"
          tabIndex={0}
          aria-label="Code. Press Tab to accept the prediction, or Esc to dismiss it."
          onKeyDown={onKeyDown}
          className="focus-visible:outline-starlight @container overflow-x-auto rounded-[11px] outline-offset-[-2px] focus-visible:outline-2"
        >
          {frame === undefined ? null : <Code frame={frame} />}
        </div>,
        <WellBody key="what">
          <p aria-live="polite" className="text-body text-text-default">
            {SUMMARY[kind][phase]}
          </p>
        </WellBody>,
      ]}
      footer={{
        status: `ln ${frame?.cursor ?? 1} · ${STATUS[phase]}`,
        action: live ? (
          <Button size="sm" variant="primary" onClick={() => setPhase(next(kind, phase))}>
            {kind === "jump" && phase === "shown" ? "Go to line 8" : "Accept"}
            <Kbd variant="plain" className="text-current opacity-70">
              Tab
            </Kbd>
          </Button>
        ) : (
          <Button size="sm" variant="ghost" onClick={() => setPhase("shown")}>
            Start again
          </Button>
        ),
      }}
    />
  );
}
