"use client";

import { cn, Kicker, SegmentedControl, type SessionState, StateIcon } from "@polaris/ui";
import { useState } from "react";
import { HostGlyph, PhoneGlyph, ThisMachine } from "./host-art";
import { InstrumentFigure, RAIL_LINE } from "./instrument";

type Lid = "open" | "closed";

type Session = { readonly title: string; readonly state: SessionState; readonly harness: string };

const W = 470;

const H = 290;

function Label({
  x,
  y,
  name,
  kicker,
  anchor = "middle",
}: {
  readonly x: number;
  readonly y: number;
  readonly name: string;
  readonly kicker: string;
  readonly anchor?: "middle" | "start";
}) {
  return (
    <>
      <text x={x} y={y} textAnchor={anchor} className="fill-text-strong text-[13px] font-medium">
        {name}
      </text>
      <text
        x={x}
        y={y + 17}
        textAnchor={anchor}
        className="fill-text-subtle font-mono text-[10px] tracking-[0.08em]"
      >
        {kicker}
      </text>
    </>
  );
}

/** The picture: devbox and the MacBook on one SSH line, the phone joining it through the relay. */
function Picture({ closed }: { readonly closed: boolean }) {
  const dash = { stroke: RAIL_LINE, strokeDasharray: "2 2", fill: "none" };

  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      className="mx-auto block w-full max-w-[460px]"
      role="img"
      aria-label={
        closed
          ? "The MacBook is asleep. devbox and the phone stay connected."
          : "devbox, this MacBook and the phone, all connected."
      }
    >
      <g className="[shape-rendering:crispEdges]">
        <path d="M110 154V170H300V186" style={dash} />
        <path d="M116 258H230V170" style={dash} />
        <rect x="109" y="159" width="3" height="3" style={{ fill: "var(--color-starlight)" }} />
        <rect x="229" y="209" width="3" height="3" style={{ fill: "var(--color-starlight)" }} />
        {closed ? (
          <path
            d="M261 166v8M265 166v8"
            style={{ stroke: "var(--color-text-subtle)", fill: "none" }}
          />
        ) : null}
      </g>
      <text x="118" y="184" className="fill-text-subtle font-mono text-[10px] tracking-[0.08em]">
        SSH
      </text>
      <text x="128" y="276" className="fill-text-subtle font-mono text-[10px] tracking-[0.08em]">
        RELAY
      </text>
      <HostGlyph art="server" at={{ x: 110, y: 150 }} lit />
      <Label x={110} y={36} name="devbox" kicker="LINUX · CONNECTED" />
      <g className="transition-opacity duration-300" style={{ opacity: closed ? 0.4 : 1 }}>
        <ThisMachine at={{ x: 300, y: 190 }} />
        <Label
          x={344}
          y={214}
          name="This MacBook"
          kicker={closed ? "YOU · ASLEEP" : "YOU · CONNECTED"}
          anchor="start"
        />
      </g>
      <PhoneGlyph at={{ x: 84, y: 280 }} lit />
      <Label x={84} y={212} name="iPhone" kicker="MOBILE APP" />
    </svg>
  );
}

function SessionList({
  host,
  workspace,
  sessions,
  asleep,
}: {
  readonly host: string;
  readonly workspace: string;
  readonly sessions: readonly Session[];
  readonly asleep: boolean;
}) {
  return (
    <div
      className={cn(
        "flex flex-col gap-1.5 px-4 py-3 transition-opacity duration-300",
        asleep && "opacity-50"
      )}
    >
      <Kicker parts={[host, `workspace ${workspace}`, ...(asleep ? ["paused"] : [])]} />
      <ul className="flex flex-col">
        {sessions.map((session) => (
          <li key={session.title} className="flex h-7 items-center gap-2.5">
            <StateIcon state={session.state} harness={session.harness} />
            <span className="text-body text-text-default min-w-0 flex-1 truncate">
              {session.title}
            </span>
            <span
              className={cn(
                "text-caption shrink-0",
                session.state === "needs-you" ? "text-needs-you-text" : "text-text-subtle"
              )}
            >
              {asleep ? "Paused" : stateWord[session.state]}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

const stateWord: Partial<Record<SessionState, string>> = {
  working: "Working",
  idle: "Idle",
  "needs-you": "Needs you",
  dormant: "Dormant",
};

/** The Hosts card, with the laptop lid as the knob: which agents keep working when it closes. */
export function HostMap() {
  const [lid, setLid] = useState<Lid>("open");
  const closed = lid === "closed";

  const mac: readonly Session[] = [
    { title: "Fix the flaky login test", state: closed ? "dormant" : "working", harness: "claude" },
    { title: "Draft the release notes", state: "idle", harness: "codex" },
  ];

  const devbox: readonly Session[] = [
    { title: "Migrate the billing tables", state: "working", harness: "claude" },
    {
      title: "Upgrade the queue client",
      state: closed ? "needs-you" : "working",
      harness: "codex",
    },
  ];

  return (
    <InstrumentFigure
      label="Clients, hosts and where agents run"
      header={{
        title: (
          <>
            Hosts
            <span className="text-caption text-text-subtle ml-2 font-normal">
              Where your agents run
            </span>
          </>
        ),
        control: (
          <SegmentedControl
            aria-label="Laptop lid"
            variant="well"
            value={lid}
            onValueChange={setLid}
            options={[
              { value: "open", label: "Lid open" },
              { value: "closed", label: "Lid closed" },
            ]}
          />
        ),
      }}
      wells={[
        <div key="picture" className="px-2 py-4">
          <Picture closed={closed} />
        </div>,
        <div key="sessions" className="divide-hairline divide-y">
          <SessionList host="devbox" workspace="api" sessions={devbox} asleep={false} />
          <SessionList host="this macbook" workspace="web" sessions={mac} asleep={closed} />
          <p aria-live="polite" className="text-body text-text-default px-4 py-3">
            {closed
              ? "The MacBook sleeps, so its daemon and its agent sessions pause. devbox does not depend on your laptop: its agents keep working, and when one needs you, the phone notifies you."
              : "Each host runs a daemon that owns its workspaces and agent sessions. The Desktop App and the Mobile App are clients: they show the sessions and send your messages."}
          </p>
        </div>,
      ]}
      footer={{
        status: closed
          ? "1 of 2 hosts asleep · 2 agents working"
          : "all 2 connected · 3 agents working",
      }}
    />
  );
}
