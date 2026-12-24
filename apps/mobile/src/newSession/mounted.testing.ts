/**
 * A mounted new session for tests: the real `useNewSession`, start sheet, ModelSheet, cards, Blocker
 * and PermissionChip over a fake Host API, with only the native boundaries stubbed.
 */
import { mock } from "bun:test";
import * as celestialCells from "@polaris/ui/celestial";
import {
  type Command,
  type CommandId,
  CommandRejected,
  HarnessAvailability,
  type HarnessKind,
  HarnessModels,
  type HarnessStatus,
  HostHarnesses,
  Model,
  ModelId,
  type ReasoningEffort,
  SessionId,
  Timestamp,
  Workspace,
  WorkspaceId,
} from "@polaris/protocol";
import { Predicate } from "effect";
import { RpcClientDefect, RpcClientError } from "effect/rpc/RpcClientError";
import { Children, isValidElement, type ReactElement, type ReactNode } from "react";
import type { MobileColours } from "../theme/appearance.ts";
import { sheetStubs } from "../sheet/sheetStubs.testing.ts";
import type { NewSessionApi } from "./api.ts";
import { mount } from "../hookHarness.testing.ts";
import type { ForkableSession, ForkTurn } from "./forkSource.ts";
import type { Loaded } from "../review/followSession.ts";
import type { SessionUse, SheetHost } from "./model.ts";
import type { Unsent } from "./sendFork.ts";

const Stub = (): null => null;

// SAFETY: the styles only read colour names off it, and each one answers with a string.
const colours = new Proxy({}, { get: (_, key) => `colour:${String(key)}` }) as MobileColours;

void mock.module("react-native", () => ({
  AccessibilityInfo: { announceForAccessibility: () => undefined },
  Settings: { get: () => undefined },
  ActivityIndicator: Stub,
  Linking: { openURL: async () => undefined },
  Platform: { OS: "ios", select: <T>(o: { ios?: T }) => o.ios },
  ScrollView: Stub,
  Switch: Stub,
  Keyboard: { dismiss: () => undefined },
  Pressable: Stub,
  StyleSheet: { create: <T>(styles: T) => styles, hairlineWidth: 1 },
  Text: Stub,
  TextInput: Stub,
  View: Stub,
  useWindowDimensions: () => ({ width: 390, height: 844, fontScale: 1, scale: 3 }),
}));

void mock.module("react-native-svg", () => ({
  default: Stub,
  Path: Stub,
  Circle: Stub,
  Rect: Stub,
  LinearGradient: Stub,
  Defs: Stub,
  Stop: Stub,
}));

void mock.module("expo-secure-store", () => ({
  getItemAsync: async () => null,
  setItemAsync: async () => undefined,
  deleteItemAsync: async () => undefined,
}));

void mock.module("../composer/useAttachments.ts", () => ({
  useAttachments: () => ({
    staging: false,
    ids: [],
    input: null,
    submission: () => ({ ids: [], attachments: [], done: () => undefined }),
    clear: () => undefined,
  }),
}));

void mock.module("../composer/useVoiceInput.ts", () => ({ useVoiceInput: () => null }));

// Every export: a later file in the same run links against this set.
void mock.module("../composer/ControlRow.tsx", () => ({
  Chevron: Stub,
  ContextRing: Stub,
  ModelChip: Stub,
  QuietChip: Stub,
  SendButton: Stub,
  SubagentMoons: Stub,
}));

void mock.module("../sheet", () => sheetStubs);

// The real cells, so later files in the same run still find every export; only the drawing is stubbed.
void mock.module("../celestial", () => ({
  ...celestialCells,
  Celestial: Stub,
  sessionCelestial: () => null,
}));

void mock.module("../theme/index.ts", () => ({
  themedStyles:
    <T>(factory: (c: MobileColours) => T) =>
    () =>
      factory(colours),
  useTheme: () => ({ colours }),
}));

const { useNewSession } = await import("./useNewSession.ts");

const { StartChips } = await import("./StartChips.tsx");

const { HarnessChoice } = await import("./HarnessChoice.tsx");

const { HarnessCards } = await import("./HarnessCards.tsx");

const { PermissionChip } = await import("../composer/PermissionChip.tsx");

const { ModelSheet } = await import("../composer/ModelSheet.tsx");

const { permissionChipProps } = await import("./permissionChoice.ts");

export const { Blocker } = await import("./Blocker.tsx");

/** The props the tests read off rendered elements. */
interface Props {
  readonly children?: ReactNode;
  readonly testID?: string;
  readonly accessibilityLabel?: string;
  readonly accessibilityState?: { readonly selected?: boolean };
  /** The Model the sheet's effort pills are for. */
  readonly model?: Model;
  readonly input?: object;
  readonly title?: string;
  readonly label?: string;
  readonly harness?: string;
  readonly caption?: string;
  readonly open?: boolean;
  readonly on?: boolean;
  readonly disabled?: boolean;
  readonly selected?: boolean;
  readonly option?: { readonly kind: string; readonly startable?: boolean };
  readonly onPress?: () => void;
  readonly onSelect?: () => void;
}

/** Every element a user could see under `node`, depth first: a closed sheet shows none of its own. */
export const visible = (node: ReactNode): ReadonlyArray<ReactElement<Props>> => {
  if (!isValidElement<Props>(node)) return [];

  if (node.type === sheetStubs.FormSheet && node.props.open !== true) return [];

  return [node, ...Children.toArray(node.props.children).flatMap(visible)];
};

/** The words on screen under `node`, joined. */
export const wordsIn = (node: ReactNode): string =>
  visible(node)
    .flatMap((e) => Children.toArray(e.props.children).filter(Predicate.isString))
    .join("");

export const model = (
  id: string,
  name: string,
  isDefault = false,
  efforts: ReadonlyArray<ReasoningEffort> = [],
  defaultEffort: ReasoningEffort | null = null,
  daybreak: Model["daybreak"] = null
) =>
  Model.make({
    id: ModelId.make(id),
    name,
    description: null,
    efforts: [...efforts],
    defaultEffort,
    isDefault,
    daybreak,
  });

export const OPUS = model("opus", "Opus 5.5", true);

export const SONNET = model("sonnet", "Sonnet 5.5");

const available = (harness: string, status: HarnessStatus) =>
  HarnessAvailability.make({
    harness,
    status,
    version: status === "not-installed" ? null : "2.1.4",
    minVersion: "2.1.0",
    olderThanTested: null,
    signInKind: null,
    detail: null,
    signInArgv: null,
  });

export const report = (statuses: Readonly<Record<string, HarnessStatus>>) =>
  HostHarnesses.make({
    harnesses: Object.entries(statuses).map(([harness, status]) => available(harness, status)),
    checkedAt: "2026-12-15T09:00:00Z",
  });

export const READY = report({ claude: "ready", codex: "ready", opencode: "needs-sign-in" });

export const ran = (
  hostId: string,
  harness: string,
  id: string | null,
  at: string
): SessionUse => ({
  workspaceId: `${hostId}-w`,
  harness,
  model: id,
  updatedAt: at,
});

/** A Host whose last Claude Code session ran Sonnet; ids differ per test, as the Model cache is shared. */
export const host = (hostId: string, hostName = hostId): SheetHost => ({
  hostId,
  hostName,
  connected: true,
  state: "connected",
  latencyMs: 4,
  route: null,
  homeDir: null,
  workspaces: [
    Workspace.make({
      id: WorkspaceId.make(`${hostId}-w`),
      path: `/code/${hostId}`,
      name: hostId,
      isGitRepo: false,
      worktreeRoot: `/code/${hostId}.worktrees`,
      hidden: false,
      registeredAt: Timestamp.make("2026-12-01T00:00:00Z"),
    }),
  ],
  sessions: [ran(hostId, "claude", "sonnet", "2026-12-14T09:00:00Z")],
  forkable: null,
  capabilities: ["session.plan-mode"],
});

export const listed = (harness: HarnessKind, models: ReadonlyArray<Model>) =>
  HarnessModels.make({
    harness,
    models: [...models],
    switchesModel: true,
    backgroundsCommands: false,
    runsShellCommands: false,
    fetchedAt: Timestamp.make("2026-12-15T09:00:00Z"),
  });

/** A session of `hostId`'s one workspace with Turns to fork. */
export const forkable = (hostId: string, id: string, harness: string): ForkableSession => ({
  id: SessionId.make(id),
  workspaceId: `${hostId}-w`,
  title: id,
  harness,
  state: "idle",
  turnCount: 2,
  updatedAt: "2026-12-14T09:00:00Z",
});

/** Claude Code lists Opus (its default) and Sonnet; every other Harness lists nothing. */
export const claudeOnly = (harness: HarnessKind) =>
  listed(harness, harness === "claude" ? [OPUS, SONNET] : []);

/** Answers kept back until `release`, as a slow Host's are. */
export const holding = () => {
  const waiting: Array<() => void> = [];

  return {
    hold: <T>(answer: () => T | Promise<T>) =>
      new Promise<T>((resolve) => waiting.push(() => resolve(answer()))),
    release: () => {
      for (const go of waiting.splice(0)) go();
    },
  };
};

export interface FakeScript {
  readonly availability: (hostId: string, refresh: boolean) => Promise<HostHarnesses>;
  /** Left out, `claudeOnly` at once. */
  readonly models?: (hostId: string, harness: HarnessKind) => Promise<HarnessModels>;
  /** The Host refuses each StartSession after it is kept, so the screen stays to send again. */
  readonly refuseStart?: boolean;
  /** The Host refuses each command of these kinds, after it is kept. */
  readonly refuse?: ReadonlyArray<Command["_tag"]>;
  /** The Host applies each command of these kinds, and its answer is lost with the connection. */
  readonly drop?: ReadonlyArray<Command["_tag"]>;
  /** Saving a draft on the Host fails. */
  readonly refuseDraft?: boolean;
}

/**
 * The Host API: `checks` holds each availability ask ("host", or "host fresh" for a refresh),
 * `asked` each Models ask, and `started` each StartSession dispatched.
 */
export const fakeApi = (script: FakeScript) => {
  const asked: Array<string> = [];
  const checks: Array<string> = [];
  const started: Array<Command> = [];
  const ids: Array<CommandId> = [];
  const drafts: Array<string> = [];
  /** Each session whose Turns are followed now, told by `tellTurns`. */
  const following = new Map<string, (turns: Loaded<ReadonlyArray<ForkTurn>>) => void>();

  const api: NewSessionApi = {
    availability: (hostId, refresh = false) => {
      checks.push(refresh ? `${hostId} fresh` : hostId);

      return script.availability(hostId, refresh);
    },
    models: (hostId, harness) => {
      asked.push(`${hostId}/${harness}`);

      return script.models?.(hostId, harness) ?? Promise.resolve(claudeOnly(harness));
    },
    dispatch: async (_hostId: string, id: CommandId, command: Command) => {
      started.push(command);
      ids.push(id);

      if (script.refuseStart === true || script.refuse?.includes(command._tag) === true)
        throw new CommandRejected({ commandId: id, reason: "refused" });

      if (script.drop?.includes(command._tag) === true)
        throw new RpcClientError({
          reason: new RpcClientDefect({ message: "connection lost", cause: null }),
        });
    },
    followTurns: (hostId, sessionId, set) => {
      following.set(`${hostId}/${sessionId}`, set);

      return () => void following.delete(`${hostId}/${sessionId}`);
    },
    saveDraft: async (_hostId, sessionId, text) => {
      if (script.refuseDraft === true) throw new Error("not connected");
      drafts.push(`${sessionId}: ${text}`);
    },
  };

  return { asked, checks, started, ids, drafts, following, api };
};

const memoryStore = {
  load: async () => null,
  save: async () => undefined,
};

export interface Screen {
  readonly hosts: () => ReadonlyArray<SheetHost>;
  readonly api: () => NewSessionApi;
  /** Hears what the screen reports: a start, a fork whose prompt was refused, a draft kept here. */
  readonly heard?: Array<string>;
  /** Each prompt a fork was left without. */
  readonly unsent?: Array<Unsent>;
  /** Whether this phone could keep a lost prompt for the fork's thread; true when left out. */
  readonly keepsUnsent?: boolean;
}

/** The mounted screen: the session, the chip's sheet as rendered, and the permission chip. */
export const open = (input: Screen) =>
  mount(() => {
    const session = useNewSession({
      hosts: input.hosts(),
      api: input.api(),
      connectionFor: () => null,
      onStarted: (hostId, sessionId) => void input.heard?.push(`started ${hostId}/${sessionId}`),
      onUnsent: async (_hostId, _sessionId, unsent) => {
        input.heard?.push(`unsent ${unsent._tag}`);
        input.unsent?.push(unsent);

        return input.keepsUnsent ?? true;
      },
      draftStore: memoryStore,
      permissionModeStore: memoryStore,
    });

    const controls = visible(StartChips({ session, wide: false }));
    const modelChip = controls.find((e) => e.props.harness !== undefined)?.props;
    const element = controls.find((e) => e.type === ModelSheet);

    const sheet = isValidElement<Parameters<typeof ModelSheet>[0]>(element)
      ? element.props.input
      : null;

    const chip = PermissionChip(permissionChipProps(session.permission));
    // Last: it has an effect, and a null sheet renders none.
    const modelSheet = sheet === null ? null : ModelSheet({ input: sheet });

    return { session, sheet, chip, modelChip, modelSheet };
  });

export type Mounted = ReturnType<typeof open>;

type Session = ReturnType<Mounted["current"]>["session"];

/** The Harness cards as `HarnessChoice` lays them out (keyboard down). */
export const cardsOf = (session: Session) => {
  const cards = visible(HarnessChoice({ session, columns: 1 })).find(
    (e) => e.type === HarnessCards
  );

  if (!isValidElement<Parameters<typeof HarnessCards>[0]>(cards)) return [];

  return visible(HarnessCards(cards.props)).filter((e) => e.props.caption !== undefined);
};

/** Each card's caption by Harness. */
export const captions = (session: Session): ReadonlyMap<string | undefined, string | undefined> =>
  new Map(cardsOf(session).map((e) => [e.props.option?.kind, e.props.caption]));

/** The Model sheet's rows for `names`, once the chip has opened it (its header has a title too). */
export const modelRows = (screen: Mounted, names: ReadonlyArray<string>) =>
  visible(screen.current().modelSheet).filter(
    (e) =>
      e.props.onPress !== undefined && e.props.title !== undefined && names.includes(e.props.title)
  );

/** The open Model sheet's effort pills, as its Effort section renders them for the Model checked. */
export const effortPills = (screen: Mounted) => {
  const section = visible(screen.current().modelSheet).find(
    (e) => e.props.model !== undefined && e.props.input !== undefined
  );

  if (section === undefined || !Predicate.isFunction(section.type)) return [];
  // SAFETY: the sheet's Efforts is a function component, called with the props it was given.
  const render = section.type as (props: Props) => ReactNode;

  return visible(render(section.props))
    .filter((e) => e.props.accessibilityState !== undefined && e.props.onPress !== undefined)
    .map((e) => ({
      effort: wordsIn(e),
      model: section.props.model,
      selected: e.props.accessibilityState?.selected === true,
      press: e.props.disabled === true ? undefined : e.props.onPress,
    }));
};

/** The permission chip's own element, which opens its sheet. */
export const permissionChip = (screen: Mounted) =>
  visible(screen.current().chip).find((e) => e.props.testID === "permission-mode");

export const startedWith = (command: Command | undefined) =>
  command !== undefined && Predicate.isTagged(command, "StartSession")
    ? {
        harness: command.harness,
        model: command.model,
        effort: command.effort,
        daybreak: command.daybreak === true,
        permissionMode: command.permissionMode,
      }
    : null;

export const typeAndSend = async (screen: Mounted) => {
  screen.current().session.draft.setText("Fix the relay");
  await screen.settle();
  await screen.current().session.send();
};
