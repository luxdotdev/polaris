"use client";

import { cn, Kicker } from "@polaris/ui";
import { type ComponentType, useState } from "react";
import { InstrumentFigure, WellBody } from "./instrument";
import {
  AcceptScene,
  ApproveScene,
  FailedScene,
  JumpScene,
  LimitedScene,
  PaletteScene,
  UpdateScene,
  UpgradeScene,
} from "./word-pairs-scenes";

type Side = {
  readonly word: string;
  readonly where: string;
  readonly means: string;
  readonly Scene: ComponentType;
};

type Pair = { readonly id: string; readonly label: string; readonly sides: readonly [Side, Side] };

const PAIRS: readonly Pair[] = [
  {
    id: "update",
    label: "update · upgrade",
    sides: [
      {
        word: "update",
        where: "Settings → About",
        means: "Replaces the Desktop App with a newer release.",
        Scene: UpdateScene,
      },
      {
        word: "upgrade",
        where: "the composer, and Settings → Hosts",
        means: "Replaces the daemon on a host with the build that the Desktop App carries.",
        Scene: UpgradeScene,
      },
    ],
  },
  {
    id: "claim",
    label: "approve · accept",
    sides: [
      {
        word: "approve",
        where: "a claim, in a constellation",
        means: "Records your verdict. The lead merges the claim later.",
        Scene: ApproveScene,
      },
      {
        word: "accept",
        where: "a claim, in a constellation",
        means: "Merges the claim now.",
        Scene: AcceptScene,
      },
    ],
  },
  {
    id: "limited",
    label: "limited · failed",
    sides: [
      {
        word: "limited",
        where: "the sidebar and the turn",
        means: "The harness stopped at a usage limit of your plan. Continue after the reset.",
        Scene: LimitedScene,
      },
      {
        word: "failed",
        where: "the sidebar",
        means:
          "The harness crashed during the turn, or the turn ended in an error. Read the error, then retry.",
        Scene: FailedScene,
      },
    ],
  },
  {
    id: "palette",
    label: "Command Palette · jump menu",
    sides: [
      {
        word: "Command Palette",
        where: "anywhere in the app",
        means: "Runs a command.",
        Scene: PaletteScene,
      },
      {
        word: "jump menu",
        where: "anywhere in the app",
        means: "Takes you to an agent session, a workspace or a host.",
        Scene: JumpScene,
      },
    ],
  },
];

function SidePanel({ side }: { readonly side: Side }) {
  const { Scene } = side;

  return (
    <div className="flex min-w-0 flex-col gap-3 px-4 py-3.5">
      <span className="flex flex-col gap-0.5">
        <span className="text-heading text-text-strong">{side.word}</span>
        <Kicker>{side.where}</Kicker>
      </span>
      <div className="bg-raised border-hairline rounded-[12px] border p-3">
        <Scene />
      </div>
      <p className="text-body text-text-default">{side.means}</p>
    </div>
  );
}

/** Pairs of easily confused words, each shown where it appears in the Desktop App. */
export function WordPairs() {
  const [id, setId] = useState("update");
  // SAFETY: `id` only ever holds an id from PAIRS, and "update" is one.
  const pair = PAIRS.find((p) => p.id === id) as Pair;

  return (
    <InstrumentFigure
      label="Easily confused words, side by side where the Desktop App shows them"
      header={{ title: "Words side by side" }}
      wells={[
        <WellBody key="pairs">
          <div role="group" aria-label="Word pair" className="flex flex-wrap gap-1">
            {PAIRS.map((p) => (
              <button
                key={p.id}
                type="button"
                aria-pressed={p.id === id}
                onClick={() => setId(p.id)}
                className={cn(
                  "text-label h-7 cursor-default rounded-full px-3",
                  "focus-visible:outline-starlight focus-visible:outline-2 focus-visible:-outline-offset-2",
                  p.id === id
                    ? "bg-fill-selected text-text-strong"
                    : "text-text-default hover:bg-fill-hover"
                )}
              >
                {p.label}
              </button>
            ))}
          </div>
        </WellBody>,
        <div key="sides" className="@container" aria-live="polite">
          <div className="divide-hairline grid divide-y @[560px]:grid-cols-2 @[560px]:divide-x @[560px]:divide-y-0">
            <SidePanel side={pair.sides[0]} />
            <SidePanel side={pair.sides[1]} />
          </div>
        </div>,
      ]}
      footer={{ status: `${PAIRS.length} pairs · the Desktop App's own words` }}
    />
  );
}
