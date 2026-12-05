"use client";

/**
 * One shared agent session seen by its owner, a Contributor and a Commenter (DESIGN.md, Shared
 * Sessions): Share or the role chip, who may answer the approval, and whether a composer shows.
 */
import {
  Button,
  ChatIcon,
  CheckIcon,
  cn,
  CodeWell,
  LockIcon,
  PixelHandIcon,
  SegmentedControl,
  UsersIcon,
} from "@polaris/ui";
import { useState } from "react";
import { InstrumentFigure, WellBody } from "./instrument";

type Seat = "owner" | "contributor" | "commenter";

type Ability = { readonly label: string; readonly seats: readonly Seat[] };

const ABILITIES: readonly Ability[] = [
  { label: "Watch the agent session live", seats: ["owner", "contributor", "commenter"] },
  { label: "Comment on messages and changes", seats: ["owner", "contributor", "commenter"] },
  { label: "Send turns", seats: ["owner", "contributor"] },
  { label: "Answer approvals", seats: ["owner", "contributor"] },
  { label: "Use terminals and edit files", seats: ["owner"] },
  { label: "Manage who has access", seats: ["owner"] },
];

/** The share sheet's role statements (features/sharing/model/login.ts), for Alex on Claude. */
const STATEMENT: Readonly<Record<Seat, string>> = {
  owner:
    "The agent session runs on your host and your Claude login. You share it, renew it and revoke it.",
  contributor:
    "Alex can send turns and answer approvals. Alex's turns run on your Claude login and count against your plan.",
  commenter: "Alex can comment on messages and changes, and can't send turns or answer approvals.",
};

const ROLE_CHIP: Readonly<Record<Exclude<Seat, "owner">, string>> = {
  contributor: "Contributor",
  commenter: "Commenter",
};

function Avatar({ initials }: { readonly initials: string }) {
  return (
    <span className="bg-fill-selected text-micro text-text-default -ml-1 grid size-6 place-items-center rounded-full shadow-[0_0_0_2px_var(--color-well)] first:ml-0">
      {initials}
    </span>
  );
}

/** The session header's right side: presence, then Share for the owner or the role chip. */
function HeaderEnd({ seat }: { readonly seat: Seat }) {
  return (
    <span className="flex shrink-0 items-center gap-2">
      <span className="flex">
        <Avatar initials={seat === "owner" ? "AR" : "LD"} />
        <Avatar initials="MK" />
      </span>
      {seat === "owner" ? (
        <Button size="sm" className="pointer-events-none gap-1.5 rounded-full" tabIndex={-1}>
          <UsersIcon size={14} />
          Share
        </Button>
      ) : (
        <span className="border-hairline text-caption text-text-default flex h-7 items-center rounded-full border px-3">
          {ROLE_CHIP[seat]}
        </span>
      )}
    </span>
  );
}

function Approval({ answers }: { readonly answers: boolean }) {
  return (
    <div className="border-hairline bg-raised flex flex-col gap-2.5 rounded-[12px] border p-3">
      <span className="text-label text-text-strong flex items-center gap-2">
        <PixelHandIcon size={14} className="text-needs-you shrink-0" />
        Claude Code wants to run a command
      </span>
      <CodeWell>bun test auth/login.test.ts</CodeWell>
      {answers ? (
        <span className="flex gap-1.5">
          <Button size="sm" variant="primary" tabIndex={-1} className="pointer-events-none">
            Approve
          </Button>
          <Button size="sm" variant="ghost" tabIndex={-1} className="pointer-events-none">
            Deny
          </Button>
        </span>
      ) : (
        <span className="text-caption text-text-subtle">
          No Approve or Deny: the owner or a contributor answers.
        </span>
      )}
    </div>
  );
}

/** A compact session panel as the chosen seat sees it. */
function SessionPanel({ seat }: { readonly seat: Seat }) {
  const author = seat === "contributor" ? "You" : "Alex Rivera";

  return (
    <div className="flex flex-col gap-3 px-4 py-3.5">
      <div className="flex min-w-0 items-center gap-3">
        <span className="text-label text-text-strong min-w-0 flex-1">Fix the flaky login test</span>
        <HeaderEnd seat={seat} />
      </div>
      <div className="flex flex-col gap-1">
        <span className="text-caption text-text-subtle">{author} · turn 4</span>
        <p className="text-body text-text-default">Retry the login tests with the new timeout.</p>
        <span className="text-caption text-text-subtle">2 comments</span>
      </div>
      <Approval answers={seat !== "commenter"} />
      {seat === "commenter" ? (
        <p className="text-caption text-text-subtle">No composer: a commenter sends no turns.</p>
      ) : (
        <div className="bg-raised border-hairline text-body text-text-subtle rounded-[12px] border px-3 py-2.5">
          Ask for a change
        </div>
      )}
    </div>
  );
}

function Abilities({ seat }: { readonly seat: Seat }) {
  return (
    <WellBody>
      <ul className="flex flex-col gap-1.5">
        {ABILITIES.map((ability) => {
          const can = ability.seats.includes(seat);

          return (
            <li
              key={ability.label}
              className={cn(
                "text-body flex items-center gap-2.5",
                can ? "text-text-default" : "text-text-subtle line-through decoration-text-faint"
              )}
            >
              {can ? (
                <CheckIcon size={14} className="text-text-strong shrink-0" />
              ) : (
                <LockIcon size={14} className="text-text-subtle shrink-0" />
              )}
              {ability.label}
            </li>
          );
        })}
      </ul>
      <p className="text-caption text-text-subtle flex gap-2 pt-1">
        <ChatIcon size={14} className="mt-0.5 shrink-0" />
        {STATEMENT[seat]}
      </p>
    </WellBody>
  );
}

/** One shared agent session, seen as its owner, a Contributor or a Commenter. */
export function ShareRoles() {
  const [seat, setSeat] = useState<Seat>("contributor");

  return (
    <InstrumentFigure
      label="A shared agent session as the owner, a contributor and a commenter see it"
      header={{ title: "One shared agent session" }}
      wells={[
        <div key="panel">
          <div className="border-hairline border-b px-4 py-3">
            <SegmentedControl<Seat>
              aria-label="Seen as"
              variant="fill"
              pill
              value={seat}
              onValueChange={setSeat}
              options={[
                { value: "owner", label: "Owner" },
                { value: "contributor", label: "Contributor" },
                { value: "commenter", label: "Commenter" },
              ]}
            />
          </div>
          <SessionPanel seat={seat} />
        </div>,
        <Abilities key="list" seat={seat} />,
      ]}
      footer={{ status: "shared for 7 days · on the owner's host" }}
    />
  );
}
