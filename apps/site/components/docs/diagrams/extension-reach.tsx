"use client";

import { Button, cn, Kicker, SegmentedControl } from "@polaris/ui";
import { useState } from "react";
import { HostGlyph, INNER, LINE } from "./host-art";
import { InstrumentFigure, RAIL_LINE } from "./instrument";

type Grant = "read" | "approve" | "turn" | "start" | "voice";

type ExtensionId = "raycast" | "g2" | "script";

type Extension = {
  readonly id: ExtensionId;
  readonly name: string;
  readonly where: string;
  readonly route: string;
  readonly grant: readonly Grant[];
};

const EXTENSIONS: readonly Extension[] = [
  {
    id: "raycast",
    name: "Raycast",
    where: "ON THIS MAC",
    route: "SOCKET",
    grant: ["read", "approve", "turn", "start"],
  },
  {
    id: "g2",
    name: "Even G2",
    where: "THROUGH THE PHONE",
    route: "TAILSCALE",
    grant: ["read", "approve", "turn", "voice"],
  },
  { id: "script", name: "standup.ts", where: "YOUR SCRIPT", route: "EITHER", grant: ["read"] },
];

/** The grant chips in Settings → Extensions' order and words. */
const CHOICES: readonly { readonly grant: Grant; readonly label: string }[] = [
  { grant: "read", label: "Read" },
  { grant: "approve", label: "Approve" },
  { grant: "turn", label: "Send turns" },
  { grant: "start", label: "Start agent sessions" },
  { grant: "voice", label: "Voice" },
];

/** What the extension tries, and the grant the daemon checks for it. */
const ATTEMPTS: readonly { readonly grant: Grant; readonly what: string }[] = [
  { grant: "read", what: "List agent sessions and approvals" },
  { grant: "approve", what: "Approve “Run the login tests”" },
  { grant: "turn", what: "Send a turn: “Run the tests again”" },
  { grant: "start", what: "Start an agent session in polaris" },
  { grant: "voice", what: "Turn your speech into text" },
];

type Pairings = Readonly<Record<ExtensionId, readonly Grant[] | "revoked">>;

const INITIAL: Pairings = {
  raycast: ["read", "approve", "turn", "start"],
  g2: ["read", "approve", "turn", "voice"],
  script: ["read"],
};

const X: Record<ExtensionId, number> = { raycast: 80, g2: 240, script: 400 };

const PATH: Record<ExtensionId, string> = {
  raycast: "M80 74V116H228V160",
  g2: "M240 74V160",
  script: "M400 74V116H252V160",
};

function Glasses({ x, y }: { readonly x: number; readonly y: number }) {
  const lens = { fill: INNER, stroke: LINE };

  return (
    <g transform={`translate(${x - 26} ${y})`}>
      <rect x="0" y="4" width="22" height="13" rx="5" style={lens} />
      <rect x="30" y="4" width="22" height="13" rx="5" style={lens} />
      <path d="M22 9q4-4 8 0M0 8L-6 3M52 8L58 3" style={{ fill: "none", stroke: LINE }} />
    </g>
  );
}

function Tile({ x, label }: { readonly x: number; readonly label: string }) {
  return (
    <g>
      <rect x={x - 22} y="14" width="44" height="22" rx="6" style={{ fill: INNER, stroke: LINE }} />
      <text x={x} y="29" textAnchor="middle" className="fill-text-default font-mono text-[10px]">
        {label}
      </text>
    </g>
  );
}

/** One extension's mark, name and line to the host; dimmed unless selected. */
function Reach({ extension, on }: { readonly extension: Extension; readonly on: boolean }) {
  const x = X[extension.id];

  return (
    <g className="transition-opacity duration-300" style={{ opacity: on ? 1 : 0.38 }}>
      <path
        d={PATH[extension.id]}
        style={{
          fill: "none",
          stroke: on ? "var(--color-starlight)" : RAIL_LINE,
          strokeDasharray: on ? undefined : "2 2",
        }}
        className="[shape-rendering:crispEdges]"
      />
      {extension.id === "g2" ? <Glasses x={x} y={14} /> : null}
      {extension.id === "raycast" ? <Tile x={x} label="⌘ ␣" /> : null}
      {extension.id === "script" ? <Tile x={x} label="{ }" /> : null}
      <text x={x} y="52" textAnchor="middle" className="fill-text-strong text-[12px] font-medium">
        {extension.name}
      </text>
      <text
        x={x}
        y="66"
        textAnchor="middle"
        className="fill-text-subtle font-mono text-[9px] tracking-[0.08em]"
      >
        {extension.where}
      </text>
      <text
        x={extension.id === "g2" ? x + 6 : x + (extension.id === "raycast" ? 6 : -6)}
        y="100"
        textAnchor={extension.id === "script" ? "end" : "start"}
        className="fill-text-subtle font-mono text-[9px] tracking-[0.08em]"
      >
        {extension.route}
      </text>
    </g>
  );
}

function Picture({ selected }: { readonly selected: ExtensionId }) {
  return (
    <svg
      viewBox="0 0 480 236"
      className="mx-auto block w-full max-w-[470px]"
      role="img"
      aria-label="Raycast on the Mac, the Even G2 glasses through the phone, and a script, each paired with the Mac Studio's daemon."
    >
      {EXTENSIONS.map((extension) => (
        <Reach key={extension.id} extension={extension} on={extension.id === selected} />
      ))}
      <HostGlyph art="mac" at={{ x: 240, y: 216 }} lit />
      <text x="292" y="190" className="fill-text-strong text-[13px] font-medium">
        Mac Studio
      </text>
      <text x="292" y="206" className="fill-text-subtle font-mono text-[9px] tracking-[0.08em]">
        DAEMON · 3 PAIRINGS
      </text>
    </svg>
  );
}

function Chip({
  label,
  on,
  disabled,
  onToggle,
}: {
  readonly label: string;
  readonly on: boolean;
  readonly disabled: boolean;
  readonly onToggle: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={on}
      disabled={disabled}
      onClick={onToggle}
      className={cn(
        "text-caption flex h-7 items-center gap-1.5 rounded-full border px-3 transition-colors select-none",
        "focus-visible:outline-starlight focus-visible:outline-2 disabled:opacity-50",
        on
          ? "text-text-strong border-[light-dark(#00000029,#ffffff29)] bg-[light-dark(#0000000f,#ffffff0f)]"
          : "text-text-subtle border-[light-dark(#00000014,#ffffff14)]"
      )}
    >
      {on ? (
        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
          <path d="M2 5.2l2 2L8 3" fill="none" stroke="currentColor" strokeWidth="1.4" />
        </svg>
      ) : null}
      {label}
    </button>
  );
}

function outcome(grant: readonly Grant[] | "revoked", needed: Grant) {
  if (grant === "revoked") return { ok: false, text: "ExtensionTokenRejected · revoked" };

  return grant.includes(needed)
    ? { ok: true, text: "allowed" }
    : { ok: false, text: `NotGranted · needs ${needed}` };
}

function Attempts({ grant }: { readonly grant: readonly Grant[] | "revoked" }) {
  return (
    <ul aria-live="polite" className="flex flex-col">
      {ATTEMPTS.map((attempt) => {
        const result = outcome(grant, attempt.grant);

        return (
          <li key={attempt.grant} className="flex min-h-7 flex-wrap items-center gap-x-3 py-0.5">
            <span
              className={cn(
                "text-body min-w-0 flex-1",
                result.ok ? "text-text-strong" : "text-text-subtle line-through decoration-1"
              )}
            >
              {attempt.what}
            </span>
            <span
              className={cn(
                "shrink-0 font-mono text-[11px]",
                result.ok ? "text-text-subtle" : "text-failed-text"
              )}
            >
              {result.text}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

const toggle = (grant: readonly Grant[], kind: Grant): readonly Grant[] =>
  grant.includes(kind)
    ? grant.filter((g) => g !== kind)
    : CHOICES.flatMap((c) => (c.grant === kind || grant.includes(c.grant) ? [c.grant] : []));

/** Three extensions on one host: pick one, choose its grant, and see what the daemon refuses. */
export function ExtensionReach() {
  const [selected, setSelected] = useState<ExtensionId>("raycast");
  const [pairings, setPairings] = useState<Pairings>(INITIAL);
  const grant = pairings[selected];
  const revoked = grant === "revoked";
  // SAFETY: `selected` is always one of EXTENSIONS' ids.
  const extension = EXTENSIONS.find((e) => e.id === selected) as Extension;

  const set = (next: readonly Grant[] | "revoked") =>
    setPairings((all) => ({ ...all, [selected]: next }));

  return (
    <InstrumentFigure
      label="Extensions paired with one host, and what each one's grant allows"
      header={{
        title: "Extensions",
        control: (
          <SegmentedControl
            aria-label="Extension"
            variant="well"
            value={selected}
            onValueChange={setSelected}
            options={[
              { value: "raycast", label: "Raycast" },
              { value: "g2", label: "G2" },
              { value: "script", label: "Script" },
            ]}
          />
        ),
      }}
      wells={[
        <div key="picture" className="px-2 py-4">
          <Picture selected={selected} />
        </div>,
        <div key="grant" className="divide-hairline divide-y">
          <div className="flex flex-col gap-2.5 px-4 py-3.5">
            <Kicker
              parts={[extension.name, revoked ? "revoked" : "grant · chosen when you pair"]}
            />
            <div className="flex flex-wrap gap-2">
              {CHOICES.map((choice) => (
                <Chip
                  key={choice.grant}
                  label={choice.label}
                  on={!revoked && grant.includes(choice.grant)}
                  disabled={revoked}
                  onToggle={() => (revoked ? undefined : set(toggle(grant, choice.grant)))}
                />
              ))}
            </div>
          </div>
          <div className="flex flex-col gap-1.5 px-4 py-3">
            <Kicker parts={["what it tries", "what the daemon says"]} />
            <Attempts grant={grant} />
          </div>
        </div>,
      ]}
      footer={{
        status: revoked
          ? `${extension.name} disconnected · pair it again to use it`
          : `${grant.length} of 5 grants · checked on every request`,
        action: (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => set(revoked ? extension.grant : "revoked")}
          >
            {revoked ? "Pair again" : "Revoke"}
          </Button>
        ),
      }}
    />
  );
}
