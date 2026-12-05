"use client";

/**
 * The first run as the Desktop App shows it (features/onboarding, features/empty/ui/HostStage.tsx,
 * computer-use/ui/OnboardingCard.tsx, settings/ui/HarnessesPage.tsx), stepped.
 */
import {
  Button,
  ButtonKeycap,
  CheckIcon,
  Dither,
  Kbd,
  Kicker,
  PixelFolderIcon,
  PixelServerIcon,
  PixelSparkleIcon,
  SettingsButton,
  SettingsCard,
  SettingsWell,
  SetupCard,
  SetupRow,
  Tile,
  Wordmark,
} from "@polaris/ui";
import { type ReactNode, useState } from "react";
import { CLAUDE_TILE_WASH } from "./instrument";
import { StageTitle, StepTour, type TourStep } from "./step-tour";

const FOUND = "Claude Code 2.1.4 · Codex 0.52.0 · 3 hosts in ~/.ssh/config";

const Screen = ({ children }: { readonly children: ReactNode }) => (
  <div className="flex flex-col items-center gap-4 px-3 py-5 @[520px]:px-6">{children}</div>
);

function Welcome({ onStart }: { readonly onStart: () => void }) {
  return (
    <Screen>
      <Wordmark />
      <div className="flex flex-col items-center gap-1.5 text-center">
        <p className="text-heading text-text-strong">The north star for your agents.</p>
        <p className="text-body text-text-default">
          Launch, steer, and review Claude Code and Codex on this Mac and every host you reach over
          SSH.
        </p>
      </div>
      <Button variant="primary" onClick={onStart}>
        Get started <ButtonKeycap>↵</ButtonKeycap>
      </Button>
      <p className="text-caption bg-fill-hover flex flex-wrap justify-center gap-x-2 rounded-[8px] px-3 py-1.5 text-center">
        <span className="text-text-strong">Found on this Mac</span>
        <span className="text-text-default">{FOUND}</span>
      </p>
    </Screen>
  );
}

function Setup() {
  return (
    <Screen>
      <StageTitle
        kicker="Set up · This Mac"
        title="Where does your code live?"
        line="Add a workspace, or start a session in your home folder. Remote hosts can come now or later."
      />
      <SetupCard className="[&_[data-slot=setup-row]]:flex-wrap [&_[data-slot=setup-row]_p]:whitespace-normal [&_[data-slot=setup-row]>div]:min-w-[180px] [&_[data-slot=tile]]:bg-(image:--wash-starlight)!">
        <SetupRow
          icon={<PixelFolderIcon size={20} />}
          title="Add a workspace"
          caption="A repository on This Mac"
          action={
            <Button variant="primary">
              Choose folder <Kbd variant="plain">⌘O</Kbd>
            </Button>
          }
        />
        <SetupRow
          icon={<PixelServerIcon size={20} />}
          title="Connect a host"
          caption="3 hosts in ~/.ssh/config · optional"
          action={<Button>Browse hosts</Button>}
        />
        <SetupRow
          icon={<PixelSparkleIcon size={20} />}
          title="Start a session"
          caption="Claude Code 2.1.4 and Codex 0.52.0 are ready on This Mac"
          action={<Button>Start session</Button>}
        />
      </SetupCard>
    </Screen>
  );
}

function ComputerUse() {
  return (
    <Screen>
      <section className="bg-raised border-hairline flex w-[520px] max-w-full flex-col gap-3 rounded-[16px] border p-2 pt-4">
        <div className="flex flex-col gap-1.5 px-3">
          <p className="text-heading text-text-strong">Let agents use apps on this Mac</p>
          <p className="text-body text-text-subtle">
            With computer use, an agent can open an app on this Mac, see it and click through it. It
            asks before each new app, and you watch it live in the transcript.
          </p>
        </div>
        <SettingsWell>
          <div className="flex flex-wrap items-center gap-3 px-4 py-3">
            <div className="flex min-w-[180px] flex-1 flex-col gap-0.5">
              <span className="text-body text-text-default">Allow computer use</span>
              <span className="text-caption text-text-subtle">
                Opens Device Control and Data Access and shows Polaris Computer Use.app to drag in
              </span>
            </div>
            <SettingsButton variant="primary">Open System Settings</SettingsButton>
          </div>
        </SettingsWell>
        <div className="flex flex-wrap items-center justify-between gap-2 px-2 pb-1">
          <span className="text-caption text-text-subtle">Later: Settings › Hosts › This Mac</span>
          <SettingsButton variant="quiet">Skip for now</SettingsButton>
        </div>
      </section>
    </Screen>
  );
}

function HarnessRow({
  kind,
  name,
  children,
}: {
  readonly kind: string;
  readonly name: string;
  readonly children: ReactNode;
}) {
  return (
    <div className="flex min-h-11 items-center gap-3 px-4 py-1.5">
      <span className="flex min-w-0 flex-1 items-center gap-2.5">
        <Tile hue={kind} size={18}>
          <Dither hue={kind} size={10} />
        </Tile>
        <span className="text-body text-text-default truncate">{name}</span>
      </span>
      <span className="flex w-[120px] shrink-0 items-center gap-1.5">{children}</span>
    </div>
  );
}

const Ready = ({ version }: { readonly version: string }) => (
  <>
    <CheckIcon size={12} className="text-text-subtle" />
    <span className="text-text-default font-mono text-[11px] leading-4">{version}</span>
  </>
);

function Harnesses() {
  const [signedIn, setSignedIn] = useState(false);

  return (
    <Screen>
      <SettingsCard
        className={`w-full max-w-[520px] ${CLAUDE_TILE_WASH}`}
        title="Readiness"
        aside={signedIn ? "2 of 2 ready" : "1 of 2 ready · 1 needs sign-in"}
        status="Polaris never reads your keys"
      >
        <SettingsWell role="table" aria-label="Readiness">
          <div className="flex items-center gap-3 px-4 py-2.5">
            <Kicker className="flex-1">Harness</Kicker>
            <Kicker className="w-[120px] shrink-0">This Mac</Kicker>
          </div>
          <HarnessRow kind="claude" name="Claude Code">
            <Ready version="2.1.4" />
          </HarnessRow>
          <HarnessRow kind="codex" name="Codex">
            {signedIn ? (
              <Ready version="0.52.0" />
            ) : (
              <SettingsButton variant="ghost" onClick={() => setSignedIn(true)}>
                Sign in
              </SettingsButton>
            )}
          </HarnessRow>
        </SettingsWell>
        {signedIn ? (
          <SettingsWell rows={false} aria-label="Sign in to Codex on This Mac">
            <p className="text-text-default px-4 py-3 font-mono text-[12px] leading-5">
              $ codex login
            </p>
          </SettingsWell>
        ) : null}
      </SettingsCard>
    </Screen>
  );
}

const steps: readonly TourStep[] = [
  {
    name: "Welcome",
    title: "Polaris opens on a welcome screen",
    text: "This Mac is already a host: the Desktop App runs a daemon on it. The footer lists what Polaris found here: each installed harness with its version, and the hosts in your ~/.ssh/config. Click Get started or press ↵.",
    status: "this mac · connected",
    screen: (go) => <Welcome onStart={() => go(1)} />,
  },
  {
    name: "Workspace",
    title: "Where does your code live?",
    text: "Choose folder (⌘O) registers a folder as a workspace, usually a git repository. Connect a host opens the same add-a-host flow as Settings → Hosts. Every row is optional: Start session runs the agent in your home folder.",
    status: "this mac · 0 workspaces",
    screen: () => <Setup />,
  },
  {
    name: "Computer use",
    title: "Let agents use apps on this Mac",
    text: "Only this Mac's own host shows this card. Open System Settings starts the one macOS step. Skip for now hides the card; you can turn on computer use later in Settings → Hosts.",
    status: "this mac · computer use off",
    screen: () => <ComputerUse />,
  },
  {
    name: "Sign-ins",
    title: "Check each harness in Settings → Harnesses",
    text: "The readiness table shows each harness on each host. A harness that needs a sign-in shows a Sign in button: it opens the harness's own sign-in in a terminal under the table. Click it to see the row turn ready.",
    status: "settings · harnesses",
    screen: () => <Harnesses />,
  },
];

/** The first run on a Mac, stepped: welcome, setup, computer use, harness sign-ins. */
export function FirstRun() {
  return (
    <StepTour
      label="The first run of the Desktop App, step by step"
      title="First run"
      steps={steps}
    />
  );
}
