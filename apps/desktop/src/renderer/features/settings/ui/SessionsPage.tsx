/**
 * Settings → Sessions (DESIGN.md, Settings redesign SR-01): new sessions beside accepting work,
 * what happens while sessions run, Suggested Replies, Visuals, idle compaction beside archive,
 * unpinned workspaces, then worker worktree setup beside the Working strip's verbs, on the Settings kit.
 * Each Harness's Model, effort and permissions stay in Settings → Harnesses. The Web App shows
 * only what it can apply: settings Hosts take from the Desktop App alone are hidden (ENG-1705).
 */
import {
  Input,
  Kicker,
  SettingsButton,
  SettingsCard,
  SettingsGrid,
  SettingsPage,
  SettingsRow,
  SettingsToggleRow,
  SettingsWell,
} from "@polaris/ui";
import { type Capability, SCHEDULES_CAPABILITY } from "@polaris/protocol";
import { useState } from "react";
import { clientCopy } from "../../../../shared/clientCopy.ts";
import { isBranchPrefix } from "../../../../shared/sessionPrefs.ts";
import { useApp, useShellActions } from "../../../shell/hooks.ts";
import { hasClientCapability } from "../../bridge.ts";
import { mayDeleteMergedBranch, mayDispatchKind } from "../../session/deviceGrants.ts";
import { hasCapability } from "../../session/hooks.ts";
import { sectionInfo } from "../model/sections.ts";
import { setSessionPrefs, useSettings } from "../store.ts";
import { SUGGESTED_REPLIES_CAPABILITY } from "../suggestedRepliesSync.ts";
import { AcceptingWorkCard } from "./AcceptBranch.tsx";
import { ArchiveCard } from "./AutoArchive.tsx";
import { HiddenWorkspaces } from "./HiddenWorkspaces.tsx";
import { IdleCompactionCard } from "./IdleCompaction.tsx";
import { ScheduleTimeReaderCard } from "./ScheduleTimeReader.tsx";
import { SuggestedRepliesCard } from "./SuggestedReplies.tsx";
import { TurnNotifications } from "./TurnNotifications.tsx";
import { Visuals } from "./Visuals.tsx";
import { WorkingVerbs } from "./WorkingVerbs.tsx";
import { WorktreeSetupSettings } from "./WorktreeSetup.tsx";

const ScreenGlyph = () => (
  <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden>
    <rect x="1.5" y="2.5" width="9" height="6" rx="1" fill="none" stroke="currentColor" />
    <path d="M4 10.5h4" stroke="currentColor" />
  </svg>
);

/** Saved on blur or ↵ when git would take it; otherwise the field says why and keeps the old one. */
const BranchPrefixField = ({ value }: { readonly value: string }) => {
  const [draft, setDraft] = useState(value);
  const valid = isBranchPrefix(draft.trim());

  const save = () => {
    const next = draft.trim();

    if (isBranchPrefix(next) && next !== value) setSessionPrefs({ branchPrefix: next });
  };

  return (
    <Input
      id="branch-prefix"
      className="text-code-inline h-[26px] w-[120px] font-mono"
      value={draft}
      placeholder="none"
      aria-invalid={!valid}
      spellCheck={false}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={save}
      onKeyDown={(event) => {
        if (event.key === "Enter") save();
      }}
    />
  );
};

/** The Desktop App, which writes Host settings and watches this computer's presence. */
const isDesktopApp = () => hasClientCapability("localHostRpcs");

/** Whether a setting published to Hosts can reach one: always on the Desktop App, else a Host's say. */
const useReachesHosts = () => {
  const hosts = useApp((s) => s.hosts);
  const desktop = isDesktopApp();

  return (capability: Capability) =>
    desktop || hosts.some((host) => hasCapability(host, capability));
};

const example = (prefix: string) => `${prefix}fix-the-login-form-3f9a`;

const NewSessionsCard = () => {
  const prefs = useSettings((s) => s.sessions);

  return (
    <SettingsCard
      title="New sessions"
      aside="Each can still choose"
      status={`Next · ${example(prefs.branchPrefix)}`}
    >
      <SettingsWell>
        <SettingsToggleRow
          title="Start on a new worktree"
          caption="Otherwise in the workspace"
          checked={prefs.newWorktree}
          onCheckedChange={(on) => setSessionPrefs({ newWorktree: on })}
        />
        <SettingsRow title="Branch prefix" caption="Named from the prompt" htmlFor="branch-prefix">
          <BranchPrefixField key={prefs.branchPrefix} value={prefs.branchPrefix} />
        </SettingsRow>
      </SettingsWell>
    </SettingsCard>
  );
};

/** OS alerts, which only Electron main posts; the Web App has no main, so it shows none (ENG-1705). */
const NotificationsWell = () => {
  const prefs = useSettings((s) => s.sessions);

  return (
    <SettingsWell aria-label="Notifications">
      <div className="px-panel flex items-baseline justify-between gap-2 pt-[calc(var(--spacing-gap)+2px)]">
        <Kicker>Notifications</Kicker>
        <span className="text-caption text-text-subtle">Muted while viewing that session</span>
      </div>
      <SettingsToggleRow
        title="When a session needs you"
        caption="The star still counts"
        checked={prefs.notifyNeedsYou}
        onCheckedChange={(on) => setSessionPrefs({ notifyNeedsYou: on })}
      />
      <SettingsToggleRow
        title="When a constellation needs you"
        caption="A question to you or a claim the lead hands up, once each"
        checked={prefs.notifyConstellations}
        onCheckedChange={(on) => setSessionPrefs({ notifyConstellations: on })}
      />
      <SettingsToggleRow
        title="When your review is requested"
        caption="One per new request on GitHub"
        checked={prefs.notifyReviewRequests}
        onCheckedChange={(on) => setSessionPrefs({ notifyReviewRequests: on })}
      />
      <TurnNotifications />
      <SettingsToggleRow
        title="Quiet my phone while I'm at this computer"
        caption="Hosts hold your phone's notifications until you step away or lock the screen"
        checked={prefs.quietPhoneWhilePresent}
        onCheckedChange={(on) => setSessionPrefs({ quietPhoneWhilePresent: on })}
      />
    </SettingsWell>
  );
};

const WhileSessionsRunCard = () => {
  const prefs = useSettings((s) => s.sessions);
  // Electron main posts the alerts and watches presence to quiet the phone; the Web App has neither.
  const desktop = isDesktopApp();

  const notify = [
    prefs.notifyNeedsYou,
    prefs.notifyConstellations,
    prefs.notifyReviewRequests,
    prefs.notifyTurnEnded,
    prefs.quietPhoneWhilePresent,
  ];

  return (
    <SettingsCard
      title="While sessions run"
      aside={
        desktop
          ? `${notify.filter(Boolean).length} of ${notify.length} notifications on`
          : undefined
      }
      status={
        desktop ? `${clientCopy().os} notifications · your phone has its own switches` : undefined
      }
    >
      <SettingsWell>
        <SettingsToggleRow
          title="Open output on a turn's first edit"
          caption="Once per turn; closing it keeps it closed until the next"
          checked={prefs.openOutputOnEdit}
          onCheckedChange={(on) => setSessionPrefs({ openOutputOnEdit: on })}
        />
        <SettingsToggleRow
          title="Collapse finished work"
          caption="A finished turn shows its reply; the steps before it open from “Worked for 2m 14s”"
          checked={prefs.collapseFinishedWork}
          onCheckedChange={(on) => setSessionPrefs({ collapseFinishedWork: on })}
        />
        <SettingsToggleRow
          title="Advanced view"
          caption="Each reply's latency, tokens and tokens per second, by its time"
          checked={prefs.advancedView}
          onCheckedChange={(on) => setSessionPrefs({ advancedView: on })}
        />
      </SettingsWell>
      {desktop ? <NotificationsWell /> : null}
    </SettingsCard>
  );
};

export const SessionsPage = () => {
  const { openSettings } = useShellActions();
  const info = sectionInfo("sessions");
  const reaches = useReachesHosts();
  const idleCompaction = reaches("sessions.idle-compaction");
  const archive = reaches("sessions.auto-archive") || mayDeleteMergedBranch();

  return (
    <SettingsPage
      title={info.title}
      blurb="How new agent sessions start, and what happens while they run."
      scope={
        isDesktopApp() ? `${clientCopy().localHost} · archive and setup per host` : "This browser"
      }
      scopeIcon={<ScreenGlyph />}
    >
      <SettingsGrid>
        <NewSessionsCard />
        <AcceptingWorkCard />
      </SettingsGrid>
      <WhileSessionsRunCard />
      {reaches(SUGGESTED_REPLIES_CAPABILITY) ? <SuggestedRepliesCard /> : null}
      {reaches(SCHEDULES_CAPABILITY) ? <ScheduleTimeReaderCard /> : null}
      {reaches("sessions.visuals") ? <Visuals /> : null}
      {idleCompaction || archive ? (
        <SettingsGrid>
          {idleCompaction ? <IdleCompactionCard /> : null}
          {archive ? <ArchiveCard /> : null}
        </SettingsGrid>
      ) : null}
      {/* Workspace edits are the Desktop App's: a Linked Device can't send them (ENG-1705). */}
      {mayDispatchKind("SetWorkspaceHidden") ? <HiddenWorkspaces /> : null}
      <SettingsGrid>
        {mayDispatchKind("SetWorktreeSetup") ? <WorktreeSetupSettings /> : null}
        <WorkingVerbs />
      </SettingsGrid>
      <p className="text-caption text-text-subtle px-gap flex items-center gap-2">
        Model, effort and permissions start per harness.
        <SettingsButton onClick={() => openSettings("harnesses")}>Open harnesses</SettingsButton>
      </p>
    </SettingsPage>
  );
};
