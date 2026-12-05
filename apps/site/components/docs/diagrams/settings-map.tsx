"use client";

/**
 * Settings as a map (features/settings/model/sections.ts): the nav's groups and pages, and for the
 * chosen page its own line, where it is stored, and the settings on it that people change most.
 */
import { cn, Kicker } from "@polaris/ui";
import { useState } from "react";
import { InstrumentFigure, WellBody } from "./instrument";

type Page = {
  readonly title: string;
  readonly blurb: string;
  /** The page's scope, as its header says it; absent where the page names none. */
  readonly scope?: string;
  /** Settings worth changing here: the row's title and what it does. */
  readonly worth?: readonly (readonly [string, string])[];
};

const GROUPS: readonly { readonly title: string; readonly pages: readonly Page[] }[] = [
  {
    title: "General",
    pages: [
      {
        title: "Polaris accounts",
        blurb:
          "The accounts you share sessions through. Each lives on an account server and signs in with GitHub.",
      },
      {
        title: "Appearance",
        blurb:
          "How Polaris looks on this Mac. These settings stay on this Mac; hosts don't share them.",
        scope: "This Mac",
        worth: [
          ["Text size", "Scales every label and message"],
          ["Reduce motion", "Stills the working dither and drops transitions"],
        ],
      },
      {
        title: "Views",
        blurb: "Which views sit in the title bar on this Mac.",
        scope: "This Mac",
        worth: [
          ["Preset", "Minimal, Full-stack, Security or All-in fills in the views once"],
          ["Views", "Each view on or off; ⌘1–⌘8 follow their order in the title bar"],
        ],
      },
      {
        title: "Keyboard",
        blurb: "Customize shortcuts on this client. Changes apply immediately.",
      },
      {
        title: "Sessions",
        blurb: "How new agent sessions start, and what happens while they run.",
        scope: "This Mac · archive and setup per host",
        worth: [
          [
            "Start on a new worktree",
            "Each agent session on its own branch, so agents never share a working tree",
          ],
          ["Open output on a turn's first edit", "Turn it off to keep the output pane closed"],
          ["When a turn finishes", "A notification, optionally only for long turns"],
          [
            "Quiet my phone while I'm at this computer",
            "Hosts hold your phone's notifications until you step away or lock the screen",
          ],
          ["Visuals", "Simple or Off for fewer drawings in replies"],
        ],
      },
      {
        title: "Editor",
        blurb: "How files edit and save in Edit mode. These settings stay on this Mac.",
        scope: "This Mac",
        worth: [["Tab completion", "Suggests as you type; Tab accepts"]],
      },
      {
        title: "Traces",
        blurb: "Where each workspace's traces go, and how commands run there are instrumented.",
        scope: "Each workspace",
      },
    ],
  },
  {
    title: "Agents",
    pages: [
      {
        title: "Harnesses",
        blurb:
          "The agent programs Polaris drives on each host. Each harness keeps its own sign-in; Polaris never reads your keys or tokens.",
        scope: "Each host",
        worth: [["Sign in", "For a harness that shows Needs sign-in on a host"]],
      },
      {
        title: "Constellations",
        blurb:
          "What a lead's workers start on when it doesn't say. The lead's own choice for a task comes first; you can still change a worker afterwards.",
        scope: "Saved on each host",
        worth: [["Workers at once", "Set per host, on the host's page in Hosts"]],
      },
      {
        title: "Usage",
        blurb:
          "Tokens from every harness on every host, read from each harness's own logs. Cost is an estimate unless the harness reports it.",
        scope: "All hosts",
      },
    ],
  },
  {
    title: "Machines",
    pages: [
      {
        title: "Hosts",
        blurb: "The machines Polaris connects to over SSH.",
        worth: [["Workers at once", "Fewer at the same time on a small machine"]],
      },
      {
        title: "Attachments",
        blurb:
          "Pasted and dropped files are staged on the host that runs the session. Choose when each host deletes them.",
        scope: "Each host",
      },
      {
        title: "Extensions",
        blurb:
          "Apps and devices that act on a host for you, like Raycast or your glasses. Each pairing allows only what you grant, and you can revoke it at any time.",
        scope: "Each host",
      },
      {
        title: "Devices",
        blurb:
          "Your phone, linked once, reaches every host through the Polaris Relay. The relay carries only encrypted traffic; unlinking a device cuts it off at once.",
        scope: "All relay hosts",
      },
      {
        title: "Voice",
        blurb:
          "Extensions that listen, such as smart glasses, send audio to a host, which transcribes it with Deepgram using that host's own key. Keys stay on their hosts and are never shown again.",
        scope: "Each host",
      },
    ],
  },
  {
    title: "Review",
    pages: [
      {
        title: "Reviewer",
        blurb:
          "The agent that writes its part of every risk summary. It reads the review checkout on the host that holds it, and never edits anything.",
        scope: "Saved on each host",
        worth: [["Reviewer", "Another harness or model for risk findings"]],
      },
      {
        title: "GitHub accounts",
        blurb:
          "Accounts this Mac uses to list pull requests and send reviews. Tokens stay in the macOS keychain; hosts fetch code with their own git credentials.",
        scope: "This Mac",
      },
    ],
  },
  {
    title: "",
    pages: [{ title: "About Polaris", blurb: "Polaris on this Mac: its version and its updates." }],
  },
];

const PAGES = new Map(GROUPS.flatMap((g) => g.pages.map((p) => [p.title, p] as const)));

function Nav({
  chosen,
  onPick,
}: {
  readonly chosen: string;
  readonly onPick: (title: string) => void;
}) {
  return (
    <nav aria-label="Settings pages" className="flex flex-col gap-3 px-2 py-3">
      {GROUPS.map((group) => (
        <div key={group.title || "about"} className="flex flex-col gap-0.5">
          {group.title === "" ? null : <Kicker className="px-2 pb-0.5">{group.title}</Kicker>}
          <div className="flex flex-wrap gap-0.5 @[47rem]:flex-col">
            {group.pages.map((page) => (
              <button
                key={page.title}
                type="button"
                aria-pressed={page.title === chosen}
                onClick={() => onPick(page.title)}
                className={cn(
                  "text-body flex h-7 cursor-default items-center gap-2 rounded-[8px] px-2 text-left",
                  page.title === chosen
                    ? "bg-fill-selected text-text-strong"
                    : "text-text-default hover:bg-fill-hover"
                )}
              >
                {page.title}
                {page.worth === undefined ? null : (
                  <span
                    aria-label="has common changes"
                    className="bg-text-subtle size-1 rounded-full"
                  />
                )}
              </button>
            ))}
          </div>
        </div>
      ))}
      <p className="text-caption text-text-subtle flex items-center gap-2 px-2">
        <span aria-hidden="true" className="bg-text-subtle size-1 rounded-full" />
        Has a setting worth changing
      </p>
    </nav>
  );
}

function Detail({ page }: { readonly page: Page }) {
  return (
    <WellBody>
      <div aria-live="polite" className="flex flex-col gap-1">
        <p className="text-heading text-text-strong">{page.title}</p>
        <p className="text-body text-text-default">{page.blurb}</p>
        {page.scope === undefined ? null : (
          <Kicker parts={["stored", page.scope]} className="pt-1" />
        )}
      </div>
      {page.worth === undefined ? (
        <p className="text-caption text-text-subtle pt-1">
          The defaults here rarely need changing.
        </p>
      ) : (
        <div className="border-hairline mt-1 flex flex-col border-t pt-2">
          <Kicker className="pb-1">Worth changing</Kicker>
          {page.worth.map(([title, what]) => (
            <div key={title} className="flex flex-col py-1.5">
              <span className="text-label text-text-strong">{title}</span>
              <span className="text-caption text-text-subtle">{what}</span>
            </div>
          ))}
        </div>
      )}
    </WellBody>
  );
}

/** Where each setting lives: pick a page in the nav to read what it controls and where it is stored. */
export function SettingsMap() {
  const [chosen, setChosen] = useState("Sessions");
  // SAFETY: chosen is only ever set from a page title in GROUPS.
  const page = PAGES.get(chosen) as Page;

  return (
    <InstrumentFigure
      label="A map of Settings: its groups and pages, what each page controls, and where it is stored"
      header={{ title: "Settings", state: "⌘," }}
      columns
      wells={[
        <Nav key="nav" chosen={chosen} onPick={setChosen} />,
        <Detail key="detail" page={page} />,
      ]}
      footer={{ status: "4 groups · 16 pages" }}
    />
  );
}
