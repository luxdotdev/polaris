/**
 * The New schedule page (DESIGN.md, New schedule; Paper SC2): the New session page's scene,
 * start choices and Harness cards, with a time phrase in the "Runs…" sentence, a "Schedule"
 * button (or "Save" while a row is loaded) and the Workspace's Schedules beneath.
 */
import {
  isKnownHarness,
  type Schedule,
  type ScheduleCreateInput,
  type ScheduleId,
  type WorkspaceId,
} from "@polaris/protocol";
import { AlarmClockIcon, Button, Scene } from "@polaris/ui";
import { Match, Predicate } from "effect";
import { useEffect, useRef, useState } from "react";
import { HostStateNote } from "../../../shell/HostState.tsx";
import { hostInSentence } from "../../../shell/hostCopy.ts";
import { useNav, useShellActions } from "../../../shell/hooks.ts";
import { useMentionSearch } from "../../composer/index.ts";
import { withDaybreak } from "../../harness/index.ts";
import { useSettings } from "../../settings/index.ts";
import { hasCapability, useHost } from "../../session/hooks.ts";
import { defaultPlacement, type PlacementChoice } from "../../session/model/newSession.ts";
import { patchSessionUi, uiKey, useSessionUi } from "../../session/state.ts";
import { DraftComposer } from "../../session/ui/DraftComposer.tsx";
import {
  NewPageScene,
  type StartChoices,
  StartCards,
  StartNotes,
  StartPicker,
  StartTools,
  useStartChoices,
} from "../../session/ui/NewSessionPage.tsx";
import { WhereLine } from "../../session/ui/placement.tsx";
import { HostMenu, WorkspaceMenu } from "../../session/ui/whereMenus.tsx";
import {
  changeSchedule,
  createSchedule,
  deleteSchedule,
  newScheduleId,
  pauseSchedule,
  readScheduleTime,
  resumeSchedule,
  runScheduleNow,
} from "../data/api.ts";
import { setEditing, useEditing } from "../data/editing.ts";
import { useSchedules, workspaceSchedules } from "../data/feed.ts";
import { dayWord, ruleWords } from "../model/rule.ts";
import { changeInput, createInput, placementChoice, type ScheduleDraft } from "../model/start.ts";
import { localZone, scheduleWhen, type ScheduleWhen } from "../model/when.ts";
import { ScheduledList } from "./ScheduledList.tsx";
import { WhenPopover } from "./WhenPopover.tsx";

export interface NewSchedulePageProps {
  readonly hostKey: string;
  readonly workspaceId: WorkspaceId;
  /** Esc leaves the page without saving anything. */
  readonly onCancel?: (() => void) | undefined;
  /** The clock for readings and presets; the wall clock unless a test or preview fixes it. */
  readonly now?: () => Date;
}

const wallClock = () => new Date();

/** "A new session each time; next Dec 13." once a time is set. */
const tailOf = (when: ScheduleWhen | null, now: Date) => {
  if (when === null) return undefined;
  const next = dayWord(new Date(when.nextFiringAt), when.zone, now);

  return Match.valueTags(when.rule, {
    Once: () => `A new session ${next === "today" || next === "tomorrow" ? next : `on ${next}`}.`,
    Cron: () => `A new session each time; next ${next}.`,
  });
};

/** A saved Schedule's choices, loaded into the page's start choices and where line. */
const useLoad = (
  schedule: Schedule | null,
  start: StartChoices,
  key: string,
  apply: (when: ScheduleWhen, placement: PlacementChoice) => void,
  now: () => Date
) => {
  const loaded = useRef<ScheduleId | null>(null);

  // Only a newly loaded Schedule replaces what the page holds; edits to it stay.
  useEffect(() => {
    if (schedule === null) {
      loaded.current = null;

      return;
    }

    if (loaded.current === schedule.id) return;
    loaded.current = schedule.id;

    if (!Predicate.isTagged(schedule.target, "NewSession")) return;
    const { harness, model, effort, daybreak, permissionMode, placement } = schedule.target.start;

    patchSessionUi(key, () => ({ draft: schedule.message }));
    apply(scheduleWhen(schedule, now()), placementChoice(placement));
    start.setPermissionMode(permissionMode);

    if (!isKnownHarness(harness)) return;
    start.setPicked({ kind: "harness", harness });
    start.setModels({
      ...start.models,
      [harness]: withDaybreak({ model, effort, serviceTier: null }, daybreak),
    });
  }, [schedule, start, key, apply, now]);
};

/** Saving the draft: a new Schedule, or the loaded one changed; null while it isn't savable. */
const saver = (
  hostKey: string,
  draft: ScheduleDraft,
  editing: Schedule | null,
  created: () => ScheduleCreateInput | null
): (() => Promise<boolean>) | null => {
  if (editing !== null) {
    const changed = changeInput(draft, editing);

    return changed === null ? null : () => changeSchedule(hostKey, changed);
  }

  const input = created();

  return input === null ? null : () => createSchedule(hostKey, input);
};

export const NewSchedulePage = ({
  hostKey,
  workspaceId,
  onCancel,
  now = wallClock,
}: NewSchedulePageProps) => {
  const start = useStartChoices(hostKey, null, {
    daybreak: hasCapability(useHost(hostKey), "session.daybreak-choices"),
  });

  const { host, hostModel } = start;
  const workspace = hostModel.workspaces.get(workspaceId);
  const key = uiKey(hostKey, `schedule:${workspaceId}`);
  const ui = useSessionUi(key);
  const asked = useNav((s) => s.newSessionAsks);
  const prefs = useSettings((s) => s.sessions);
  const [placement, setPlacement] = useState<PlacementChoice | null>(null);
  const [when, setWhen] = useState<ScheduleWhen | null>(null);
  const [whenOpen, setWhenOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  // Chosen up front, so a retried create makes one Schedule.
  const [scheduleId, setScheduleId] = useState(newScheduleId);
  const schedules = workspaceSchedules(useSchedules(hostKey), workspaceId);
  const { selectSession } = useShellActions();
  const editingId = useEditing(hostKey, workspaceId);

  // An agent's Schedule into its own session is never loaded: Save would make it a new session's.
  const editing =
    schedules.find((s) => s.id === editingId && Predicate.isTagged(s.target, "NewSession")) ?? null;

  const zone = when?.zone ?? localZone();

  useLoad(
    editing,
    start,
    key,
    (loaded, saved) => {
      setWhen(loaded);
      setPlacement(saved);
    },
    now
  );

  const mentions = useMentionSearch(
    hostKey,
    workspace?.path ?? null,
    hasCapability(host, "files.search")
  );

  if (workspace === undefined)
    return <Scene className="h-full flex-1" data-testid="new-schedule" />;
  const where = placement ?? defaultPlacement(workspace.isGitRepo, prefs.newWorktree);
  const harness = start.chosen;
  const model = harness === null ? null : (start.models[harness] ?? null);

  const draft: ScheduleDraft = {
    message: ui.draft,
    when,
    harness: start.startable ? harness : null,
    model: model?.model ?? null,
    effort: model?.effort ?? null,
    daybreak: model?.daybreak,
    permissionMode: start.starting.mode,
    placement: where,
  };

  const save = saver(hostKey, draft, editing, () => createInput(draft, scheduleId, workspaceId));

  const connected = host?.status.state === "connected";
  const canSubmit = connected && !busy && !start.gated.waiting && save !== null;

  const reset = () => {
    patchSessionUi(key, () => ({ draft: "" }));
    setWhen(null);
    setScheduleId(newScheduleId());
    setEditing(hostKey, workspaceId, null);
  };

  const submit = () => {
    if (!canSubmit || save === null) return;
    setBusy(true);
    void save().then((ok) => {
      setBusy(false);

      if (ok) reset();
    });
  };

  const head =
    [...hostModel.worktrees.values()].find((w) => w.workspaceId === workspaceId && w.isMain)
      ?.branch ?? null;

  const whereMenu = { host, hostKey, workspaceId, draft: ui.draft };
  const today = now();

  return (
    <NewPageScene
      testId="new-schedule"
      kicker={`${editing === null ? "New schedule" : "Editing schedule"} · ${workspace.name}`}
      headline="What should happen while you're away?"
      where={
        <WhereLine
          when={
            <WhenPopover
              phrase={
                when === null ? "at a time you pick" : ruleWords(when.rule, when.zone, today).phrase
              }
              value={when}
              onSet={setWhen}
              read={(words, at) => readScheduleTime(hostKey, words, at)}
              hostName={hostInSentence(host)}
              zone={zone}
              now={now}
              open={whenOpen}
              onOpenChange={setWhenOpen}
            />
          }
          tail={tailOf(when, today)}
          hostLabel={<HostMenu {...whereMenu} />}
          path={<WorkspaceMenu {...whereMenu} path={workspace.path} />}
          placement={where}
          worktrees={[...hostModel.worktrees.values()].filter(
            (w) => w.workspaceId === workspaceId && !w.isMain
          )}
          canWorktree={workspace.isGitRepo}
          head={head}
          others={0}
          onChange={setPlacement}
        />
      }
    >
      <DraftComposer
        hostKey={hostKey}
        className="rounded-card"
        harness={start.hue ?? ""}
        autoFocus
        focusKey={asked}
        picker={<StartPicker hostKey={hostKey} start={start} />}
        tools={<StartTools start={start} />}
        value={ui.draft}
        onChange={(text) => patchSessionUi(key, () => ({ draft: text }))}
        onSubmit={submit}
        canSubmit={canSubmit}
        placeholder="Describe what should happen"
        onEscape={() => {
          if (editing !== null) reset();
          else onCancel?.();
        }}
        attachments={[]}
        uploads={[]}
        onRemoveAttachment={() => undefined}
        branch={
          where.kind === "new-worktree"
            ? `new worktree from ${where.base ?? head ?? "HEAD"}`
            : undefined
        }
        status={
          editing === null ? undefined : (
            <Button
              variant="ghost"
              size="sm"
              className="rounded-full"
              data-testid="schedule-new"
              onClick={reset}
            >
              New schedule
            </Button>
          )
        }
        sendAs={{
          label: editing === null ? "Schedule" : "Save",
          icon: <AlarmClockIcon size={16} strokeWidth={1.7} />,
        }}
        mentions={mentions}
      />
      {host === undefined || connected ? null : (
        <div className="-mt-1.5 px-3">
          <HostStateNote host={host} />
        </div>
      )}
      <StartNotes start={start} noun="each session" />
      <StartCards hostKey={hostKey} start={start} canFork={false} />
      <ScheduledList
        workspaceName={workspace.name}
        schedules={schedules}
        editing={editing?.id ?? null}
        now={today}
        onEdit={(schedule) => setEditing(hostKey, workspaceId, schedule.id)}
        onOpenSession={(schedule) => {
          if (!Predicate.isTagged(schedule.target, "OwnSession")) return;
          selectSession({ hostKey, sessionId: schedule.target.sessionId });
        }}
        sessionTitle={(schedule) =>
          (Predicate.isTagged(schedule.target, "OwnSession")
            ? hostModel.sessions.get(schedule.target.sessionId)?.session.title
            : undefined) || "Untitled session"
        }
        onRunNow={(schedule) => void runScheduleNow(hostKey, schedule.id)}
        onPause={(schedule) => void pauseSchedule(hostKey, schedule.id)}
        onResume={(schedule) => void resumeSchedule(hostKey, schedule.id)}
        onDelete={(schedule) => {
          if (schedule.id === editing?.id) reset();
          void deleteSchedule(hostKey, schedule.id);
        }}
      />
    </NewPageScene>
  );
};
