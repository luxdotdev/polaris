"use client";

import { Button, cn, Kicker } from "@polaris/ui";
import { type ReactNode, useEffect, useRef, useState } from "react";
import {
  type Glass,
  type GlassRow,
  HOST,
  INITIAL,
  type Input,
  LABEL,
  menuOf,
  REVIEW,
  type Screen,
  spoken,
  step,
} from "./g2-model";
import { InstrumentFigure, WellBody } from "./instrument";

const WORD_MS = 260;

const SESSION_HINT = "Tap: actions · hold: speak · double-tap: back";

/** A list container: the selected row outlined, as the glasses draw it. */
function List({
  header,
  items,
  index,
}: {
  readonly header: string;
  readonly items: readonly string[];
  readonly index: number;
}) {
  return (
    <div className="flex h-full flex-col">
      <p className="truncate pb-[1.2cqw]">{header}</p>
      <ul className="flex flex-col gap-[0.6cqw]">
        {items.map((item, i) => (
          <li
            key={item}
            className={cn(
              "truncate rounded-[0.8cqw] border px-[1.2cqw] py-[0.3cqw]",
              i === index ? "border-current" : "border-transparent"
            )}
          >
            {item}
          </li>
        ))}
      </ul>
    </div>
  );
}

function Full({ children }: { readonly children: string }) {
  return <p className="whitespace-pre-wrap">{children}</p>;
}

function sessionText(row: GlassRow, notice: string | null) {
  const status = `${LABEL[row.state]} · ${HOST}`;

  const body =
    row.approval === null ? row.last : `Approval: ${row.approval.title}\n${row.approval.detail}`;

  return [row.title, status, ...(notice === null ? [] : [notice]), "", body, "", SESSION_HINT].join(
    "\n"
  );
}

function sessionsHeader(rows: readonly GlassRow[]) {
  const waiting = rows.filter((row) => row.state === "needs-you").length;

  return waiting > 0
    ? `${waiting} need${waiting === 1 ? "s" : ""} you`
    : `${rows.length} agent sessions`;
}

/** What the lens shows for the screen, in the app's own words. */
function Lens({ glass }: { readonly glass: Glass }) {
  const { screen } = glass;

  if (screen.kind === "sessions")
    return (
      <List
        header={sessionsHeader(glass.rows)}
        items={glass.rows.map((row) => `${LABEL[row.state]} · ${row.title}`)}
        index={screen.index}
      />
    );
  const row = glass.rows.find((r) => r.id === screen.id);

  if (row === undefined) return null;

  switch (screen.kind) {
    case "session":
      return <Full>{sessionText(row, glass.notice)}</Full>;
    case "menu":
      return (
        <List
          header={row.title}
          items={menuOf(row).map((item) => item.label)}
          index={screen.index}
        />
      );
    case "listening":
      return <Full>{`Listening · release or tap to stop\n\n${spoken(screen.words)}`}</Full>;
    case "review":
      return (
        <div className="flex h-full flex-col justify-between">
          <Full>{spoken(screen.words)}</Full>
          <List header="" items={REVIEW} index={screen.index} />
        </div>
      );
  }
}

const EXPLAIN: Record<Screen["kind"], { readonly name: string; readonly text: string }> = {
  sessions: {
    name: "sessions",
    text: "Every agent session on your paired hosts, the ones that need you first. Scroll to one and tap to open it.",
  },
  session: {
    name: "session",
    text: "The oldest approval waiting, or the last reply. Tap for actions, hold to speak a reply, double-tap to go back.",
  },
  menu: {
    name: "actions",
    text: "What you can do now. Tap to choose it. A running turn offers Interrupt; an idle agent session offers replies.",
  },
  listening: {
    name: "voice",
    text: "The host turns your speech into text as you speak. Let go to stop.",
  },
  review: {
    name: "voice",
    text: "Nothing reaches the agent until you choose Send. Retry records again; Cancel drops it.",
  },
};

/** A touchpad gesture: a click for scroll, tap and double-tap; press and release for hold. */
function Control({
  children,
  input,
  onPress,
}: {
  readonly children: ReactNode;
  readonly input: Input;
  readonly onPress: (input: Input) => void;
}) {
  const held = useRef(false);

  const down = () => {
    held.current = true;
    onPress("hold");
  };

  const up = () => {
    if (held.current) onPress("release");
    held.current = false;
  };

  const press =
    input === "hold"
      ? {
          onPointerDown: down,
          onPointerUp: up,
          onPointerLeave: up,
          onKeyDown: (event: { readonly key: string; readonly repeat: boolean }) => {
            if (event.key === " " && !event.repeat) down();
          },
          onKeyUp: (event: { readonly key: string }) => {
            if (event.key === " ") up();
          },
        }
      : { onClick: () => onPress(input) };

  return (
    <Button
      size="sm"
      variant={input === "hold" ? "primary" : "ghost"}
      className="touch-none select-none"
      {...press}
    >
      {children}
    </Button>
  );
}

/** The G2 app on the glasses: tap, hold to speak, double-tap and scroll, as on the touchpad. */
export function G2Hud() {
  const [glass, setGlass] = useState<Glass>(INITIAL);

  const press = (input: Input) =>
    setGlass((g) => (input === "release" && g.screen.kind !== "listening" ? g : step(g, input)));

  const listening = glass.screen.kind === "listening";

  useEffect(() => {
    if (!listening) return;
    const timer = setInterval(() => setGlass((g) => step(g, "word")), WORD_MS);

    return () => clearInterval(timer);
  }, [listening]);

  const explain = EXPLAIN[glass.screen.kind];

  return (
    <InstrumentFigure
      label="The Polaris app on the Even G2 glasses"
      header={{ title: "Even G2", state: explain.name }}
      wells={[
        <div key="lens" className="p-3">
          <div
            className="bg-surface-sunken text-diff-added-text @container aspect-[2/1] w-full overflow-hidden rounded-[14px] p-[3cqw] font-mono text-[clamp(8px,3cqw,15px)] leading-[1.4] [color-scheme:dark]"
            role="img"
            aria-label="What the glasses show"
          >
            <Lens glass={glass} />
          </div>
        </div>,
        <WellBody key="controls">
          <div className="flex flex-wrap items-center gap-1">
            <Control input="up" onPress={press}>
              Scroll ↑
            </Control>
            <Control input="down" onPress={press}>
              Scroll ↓
            </Control>
            <Control input="tap" onPress={press}>
              Tap
            </Control>
            <Control input="double-tap" onPress={press}>
              Double-tap
            </Control>
            <Control input="hold" onPress={press}>
              Hold to speak
            </Control>
          </div>
          <Kicker parts={["touchpad", explain.name]} />
          <p aria-live="polite" className="text-body text-text-default">
            {explain.text}
          </p>
        </WellBody>,
      ]}
      footer={{
        status: `${HOST} · connected`,
        action: (
          <Button size="sm" variant="ghost" onClick={() => setGlass(INITIAL)}>
            Start again
          </Button>
        ),
      }}
    />
  );
}
