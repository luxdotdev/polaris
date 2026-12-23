/**
 * The model sheet's state and commands: the session's Harness's Models (asked once per Harness),
 * the Harnesses a Fork can move to, and SetModel / SetPermissionMode / ForkSession sent to the Host.
 */
import type {
  Capability,
  Command,
  HarnessKind,
  Model,
  PermissionMode,
  ReasoningEffort,
  Turn,
  TurnId,
} from "@polaris/protocol";
import { Option } from "effect";
import { useEffect, useState, useSyncExternalStore } from "react";
import { useNavigation } from "../navigation/navigation.ts";
import { type HarnessOption, harnessOptions } from "../newSession/harness.ts";
import { newSessionId, type PermissionOption } from "../newSession/model.ts";
import { forkOffer } from "../runtime/deviceMay.ts";
import type { HostConnection } from "../runtime/hostConnection.ts";
import type { Session } from "../thread/fold.ts";
import { newCommandId } from "../thread/source.ts";
import {
  changeNote,
  currentModel,
  DaybreakChoice,
  daybreakChoiceOf,
  daybreakFor,
  modelLabel,
  forkCommand,
  ModelChange,
  permissionModesFor,
  setModelCommand,
  setPermissionCommand,
} from "./modelSheet.ts";
import {
  modelsFor,
  rememberModels,
  rememberSteersAttachments,
  rememberStopsSubagents,
} from "./modelNames.ts";
import {
  changeKey,
  listingOf,
  type ModelsAnswer,
  type ModelsAsk,
  runChange,
  sheetChangeOf,
  sheetChanges,
} from "./sheetChange.ts";

export interface ModelSheetInput {
  readonly open: boolean;
  readonly setOpen: (open: boolean) => void;
  readonly harness: HarnessKind;
  /** The Harness's Models, in its order; empty while loading or when it won't say. */
  readonly models: ReadonlyArray<Model>;
  readonly model: Model | null;
  /** The shown Model is only a displayed default, so a tap on it still picks it (pins it). */
  readonly reselect?: boolean;
  /** The chip's words: the Model's name, else its id, else "Default". */
  readonly label: string;
  readonly effort: ReasoningEffort | null;
  readonly change: ModelChange;
  readonly note: string | null;
  /** Other Harnesses a Fork can move to; empty without a finished Turn. */
  readonly forkTo: ReadonlyArray<HarnessOption>;
  /** "fork": picking another Harness forks the session; "choose": it is the one it starts on. */
  readonly harnessPick: "fork" | "choose";
  readonly permission: PermissionMode;
  readonly permissions: ReadonlyArray<PermissionOption>;
  /** Why the last change didn't go through; null when it did. */
  readonly error: string | null;
  /** Daybreak for the session (ADR 0147): a switch on a Model that takes it. */
  readonly daybreak: DaybreakChoice;
  readonly pickModel: (model: Model, effort: ReasoningEffort | null) => void;
  readonly setDaybreak: (on: boolean) => void;
  readonly pickPermission: (mode: PermissionMode) => void;
  readonly forkOn: (harness: HarnessKind) => void;
}

export interface ModelSheetContext {
  readonly hostId: string;
  readonly connection: HostConnection | null;
  /** The connection's epoch: a reconnect asks the Host for the Models again. */
  readonly epoch: number;
  readonly capabilities: ReadonlyArray<Capability>;
  readonly session: Session;
  readonly turnInFlight: boolean;
  /** The last Turn that ended, which a Fork starts from; null before any. */
  readonly lastFinished: TurnId | null;
}

/** What the sheet changes, from the thread's fold; the Host only while it's connected. */
export const sheetContextOf = (
  connection: HostConnection,
  live: boolean,
  fold: { readonly session: Session; readonly turns: ReadonlyArray<{ readonly turn: Turn }> }
): ModelSheetContext => ({
  hostId: connection.hostId,
  connection: live ? connection : null,
  epoch: connection.status().epoch,
  capabilities: connection.status().capabilities,
  session: fold.session,
  turnInFlight: fold.turns.at(-1)?.turn.status === "working",
  lastFinished: fold.turns.findLast((t) => t.turn.status !== "working")?.turn.id ?? null,
});

/** The session's Harness's Models, asked again for a new Host, Harness or connection, or on `asks`. */
const useModels = (connection: HostConnection | null, ask: ModelsAsk) => {
  const [answer, setAnswer] = useState<ModelsAnswer | null>(null);
  const { hostId, harness, epoch, asks } = ask;

  useEffect(() => {
    if (connection === null) return;
    let live = true;
    const asked: ModelsAsk = { hostId, harness, epoch, asks };

    void connection
      .run((client) => client["harness.models"]({ harness, refresh: false }))
      .then((reply) => {
        rememberModels(hostId, harness, reply.models);
        rememberSteersAttachments(hostId, harness, reply.steersAttachments);
        rememberStopsSubagents(hostId, harness, reply.stopsSubagents === true);

        if (live)
          setAnswer({
            ask: asked,
            listing: "listed",
            models: reply.models,
            switchesModel: reply.switchesModel,
          });
      })
      .catch(() => {
        if (live) setAnswer({ ask: asked, listing: "failed", models: [], switchesModel: false });
      });

    return () => {
      live = false;
    };
  }, [hostId, connection, harness, epoch, asks]);

  const shown = listingOf(answer, ask);

  return { ...shown, models: modelsFor(hostId, harness, shown.models) };
};

/** The Host's Harnesses, asked when the sheet opens: Fork targets and the modes each keeps. */
const useHarnesses = (connection: HostConnection | null, open: boolean) => {
  const [options, setOptions] = useState<ReadonlyArray<HarnessOption>>([]);

  useEffect(() => {
    if (connection === null || !open) return;
    let live = true;

    void connection
      .run((client) => client["harness.availability"]({ refresh: false }))
      .then((report) => {
        if (live) setOptions(harnessOptions(report));
      })
      .catch(() => undefined);

    return () => {
      live = false;
    };
  }, [connection, open]);

  return options;
};

export const useModelSheet = (ctx: ModelSheetContext): ModelSheetInput => {
  const { connection, session } = ctx;
  const navigation = useNavigation();
  const [open, setOpenState] = useState(false);
  const [asks, setAsks] = useState(0);
  const ask = { hostId: ctx.hostId, harness: session.harness, epoch: ctx.epoch, asks };
  const listed = useModels(connection, ask);
  const key = changeKey(ctx.hostId, String(session.id));
  const last = useSyncExternalStore(sheetChanges.subscribe, () => sheetChanges.get(key));
  const error = last.value === "failed" ? Option.getOrNull(last.context.error) : null;

  const setOpen = (next: boolean) => {
    if (next && listed.listing === "failed") setAsks((n) => n + 1);
    setOpenState(next);
  };

  const harnesses = useHarnesses(connection, open);
  const forkable = harnesses.filter((o) => o.kind !== session.harness && o.startable);
  const kept = harnesses.find((o) => o.kind === session.harness)?.permissionModes;
  const model = currentModel(listed.models, session.model);

  const change = sheetChangeOf({
    listing: listed.listing,
    switchesModel: listed.switchesModel,
    capabilities: ctx.capabilities,
    turnInFlight: ctx.turnInFlight,
    hasFinishedTurn: ctx.lastFinished !== null,
  });

  const send = (command: Command) => {
    if (connection === null) return Promise.resolve(false);

    return runChange(
      key,
      (c) =>
        connection
          .run((client) => client.dispatch({ commandId: newCommandId(), command: c }))
          .then(() => undefined),
      command
    );
  };

  const fork = (
    harness: HarnessKind,
    picked: Model | null,
    effort: ReasoningEffort | null,
    daybreak?: boolean
  ) => {
    if (ctx.lastFinished === null) return;
    const sessionId = newSessionId();

    const command = forkCommand({
      sessionId,
      fromSessionId: session.id,
      fromTurnId: ctx.lastFinished,
      harness,
      model: picked,
      effort,
      daybreak,
    });

    void send(command).then((ok) => {
      if (!ok) return;
      setOpen(false);
      navigation.push({
        screen: "thread",
        hostId: connection?.hostId ?? "",
        sessionId: String(sessionId),
      });
    });
  };

  const pick = (picked: Model, effort: ReasoningEffort | null, wanted: boolean) => {
    const daybreak = daybreakFor(ctx.capabilities, picked, wanted);

    ModelChange.$match(change, {
      Set: () => void send(setModelCommand(session.id, picked, effort, daybreak)),
      Fork: () => fork(session.harness, picked, effort, daybreak),
      Blocked: () => undefined,
      Unchecked: () => undefined,
    });
  };

  return {
    open,
    setOpen,
    harness: session.harness,
    models: listed.models,
    model,
    label: modelLabel(model, session.model),
    effort: session.effort,
    change,
    note: changeNote(change),
    forkTo: ctx.lastFinished !== null && forkOffer(ctx.capabilities) === "here" ? forkable : [],
    harnessPick: "fork",
    permission: session.permissionMode,
    permissions: permissionModesFor(ctx.capabilities, kept),
    error,
    daybreak: daybreakChoiceOf({
      harness: session.harness,
      capabilities: ctx.capabilities,
      model,
      on: session.daybreak,
    }),
    pickModel: (picked, effort) => pick(picked, effort, session.daybreak),
    setDaybreak: (on) => {
      if (model !== null) pick(model, session.effort, on);
    },
    pickPermission: (mode) => {
      if (mode !== session.permissionMode) void send(setPermissionCommand(session.id, mode));
    },
    forkOn: (harness) => fork(harness, null, null),
  };
};
