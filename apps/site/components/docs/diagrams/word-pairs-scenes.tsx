"use client";

/**
 * Where each confused word shows in the Desktop App, in its own copy: Settings → About, the
 * composer's notice, the claim card, sidebar rows and session cards, the palette and the jump menu.
 */
import {
  Button,
  Kbd,
  PixelHourglassIcon,
  SearchIcon,
  SegmentedControl,
  type SessionState,
  StateIcon,
  Switch,
} from "@polaris/ui";
import type { ReactNode } from "react";

const noop = () => undefined;

function Row({
  state,
  title,
  line,
}: {
  readonly state: SessionState;
  readonly title: string;
  readonly line: string;
}) {
  return (
    <div className="flex items-start gap-2.5 px-1 py-1">
      <span className="pt-0.5">
        <StateIcon state={state} harness="claude" size={14} />
      </span>
      <span className="flex min-w-0 flex-col">
        <span className="text-body text-text-strong">{title}</span>
        <span className="text-caption text-text-subtle">{line}</span>
      </span>
    </div>
  );
}

export function UpdateScene() {
  return (
    <div className="flex flex-col gap-2">
      <span className="text-label text-text-strong">Polaris 0.13.0 is ready</span>
      <span className="text-caption text-text-subtle">
        Installs when you restart or quit; agent sessions keep working
      </span>
      <span>
        <Button size="sm" variant="secondary" tabIndex={-1} className="pointer-events-none">
          Restart to update
        </Button>
      </span>
    </div>
  );
}

export function UpgradeScene() {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-caption text-text-default min-w-0 flex-1">
        Skills need a newer daemon on Mac Studio
      </span>
      <Button size="sm" variant="secondary" tabIndex={-1} className="pointer-events-none">
        Upgrade daemon
      </Button>
    </div>
  );
}

function ClaimTabs({ value }: { readonly value: "approve" | "accept" }) {
  return (
    <div inert className="pointer-events-none">
      <SegmentedControl
        aria-label="Review"
        variant="fill"
        value={value}
        onValueChange={noop}
        options={[
          { value: "approve", label: "Approve" },
          { value: "accept", label: "Accept" },
          { value: "send-back", label: "Send back" },
        ]}
      />
    </div>
  );
}

const Mono = ({ children }: { readonly children: ReactNode }) => (
  <span className="font-mono text-[12px]">{children}</span>
);

export function ApproveScene() {
  return (
    <div className="flex flex-col gap-2.5">
      <ClaimTabs value="approve" />
      <p className="text-body text-text-default">
        Records your verdict. The lead merges <Mono>worker/t3</Mono> at <Mono>8e41d07</Mono> into{" "}
        <Mono>lead/billing</Mono> and accepts it.
      </p>
      <span className="flex items-center gap-2">
        <Button size="sm" variant="primary" tabIndex={-1} className="pointer-events-none">
          Approve T3
        </Button>
        <span className="text-caption text-text-subtle ml-auto">the lead is told</span>
      </span>
    </div>
  );
}

export function AcceptScene() {
  return (
    <div className="flex flex-col gap-2.5">
      <ClaimTabs value="accept" />
      <span className="flex items-center gap-2">
        <Button size="sm" variant="primary" tabIndex={-1} className="pointer-events-none">
          Accept T3
        </Button>
        <span className="text-caption text-text-subtle ml-auto">the lead is told</span>
      </span>
    </div>
  );
}

export function LimitedScene() {
  return (
    <div className="flex flex-col gap-2.5">
      <Row state="limited" title="Draft the release notes" line="Usage limit · resets 14:00" />
      <div className="border-hairline bg-surface-raised flex flex-col gap-2.5 rounded-[10px] border px-3 py-2.5">
        <span className="text-label text-text-default flex items-center gap-2">
          <PixelHourglassIcon size={14} className="text-text-subtle shrink-0" />
          Usage limit · resets 14:00
        </span>
        <span className="flex flex-wrap items-center gap-3">
          <Button size="sm" variant="secondary" tabIndex={-1} className="pointer-events-none">
            Continue
          </Button>
          <span className="text-caption text-text-default ml-auto flex items-center gap-2">
            Resume at reset
            <Switch checked={false} tabIndex={-1} className="pointer-events-none" />
          </span>
        </span>
      </div>
    </div>
  );
}

export function FailedScene() {
  return (
    <Row state="failed" title="Migrate the billing tables" line="Claude Code exited with code 1" />
  );
}

function SearchField({
  placeholder,
  keys,
}: {
  readonly placeholder: string;
  readonly keys: string;
}) {
  return (
    <span className="bg-raised border-hairline text-body text-text-subtle flex min-h-8 items-center gap-2 rounded-[10px] border px-2.5 py-1.5">
      <SearchIcon size={14} className="shrink-0" />
      <span className="min-w-0 flex-1">{placeholder}</span>
      <Kbd>{keys}</Kbd>
    </span>
  );
}

export function PaletteScene() {
  return (
    <div className="flex flex-col gap-1.5">
      <SearchField placeholder="Run a command" keys="⇧⌘P" />
      <span className="text-body text-text-default flex justify-between px-1">
        New session in polaris <Kbd variant="plain">⌘N</Kbd>
      </span>
      <span className="text-body text-text-default flex justify-between px-1">
        Go to Review <Kbd variant="plain">⌘2</Kbd>
      </span>
    </div>
  );
}

export function JumpScene() {
  return (
    <div className="flex flex-col gap-1.5">
      <SearchField placeholder="Jump to a session or workspace" keys="⌘K" />
      <Row state="needs-you" title="Fix the flaky login test" line="Needs you" />
      <Row state="idle" title="Draft the release notes" line="Idle · turn 2" />
    </div>
  );
}
