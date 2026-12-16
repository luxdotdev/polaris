/**
 * A mounted new session: the real `useNewSession`, cards, Blocker and PermissionChip over a fake
 * Host API, with only the native boundaries stubbed. Each test drives the screen's own callbacks.
 */
import { describe, expect, mock, test } from "bun:test";
import * as celestialCells from "@polaris/ui/celestial";
import {
  type Command,
  type CommandId,
  HarnessAvailability,
  type HarnessKind,
  HarnessModels,
  type HarnessStatus,
  HostHarnesses,
  Model,
  ModelId,
  Timestamp,
  Workspace,
  WorkspaceId,
} from "@polaris/protocol";
import { Predicate } from "effect";
import { Children, isValidElement, type ReactElement, type ReactNode } from "react";
import type { MobileColours } from "../theme/appearance.ts";
import { fakeReact, mount } from "./hookHarness.testing.ts";
import type { SheetHost } from "./model.ts";

const Stub = (): null => null;

// SAFETY: the styles only read colour names off it, and each one answers with a string.
const colours = new Proxy({}, { get: (_, key) => `colour:${String(key)}` }) as MobileColours;

void mock.module("react", () => fakeReact);

void mock.module("react-native", () => ({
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

void mock.module("react-native-svg", () => ({ default: Stub, Path: Stub }));

void mock.module("expo-secure-store", () => ({
  getItemAsync: async () => null,
  setItemAsync: async () => undefined,
  deleteItemAsync: async () => undefined,
}));

void mock.module("../composer/useAttachments.ts", () => ({
  useAttachments: () => ({ staging: false, ids: [], input: null, clear: () => undefined }),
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

void mock.module("../composer/ModelSheet.tsx", () => ({ SheetOption: Stub, ModelSheet: Stub }));

void mock.module("../sheet", () => ({ InstrumentSheet: Stub, SheetHeader: Stub, Well: Stub }));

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

const { useStartSheet } = await import("./useStartSheet.ts");

const { HarnessChoice } = await import("./HarnessChoice.tsx");

const { HarnessCards } = await import("./HarnessCards.tsx");

const { Blocker } = await import("./Blocker.tsx");

const { PermissionChip } = await import("../composer/PermissionChip.tsx");

const { permissionChipProps } = await import("./permissionChoice.ts");

/** The props the tests read off rendered elements. */
interface Props {
  readonly children?: ReactNode;
  readonly testID?: string;
  readonly title?: string;
  readonly caption?: string;
  readonly option?: { readonly kind: string };
  readonly onPress?: () => void;
}

/** Every element under `node`, depth first, without rendering the components it names. */
const elements = (node: ReactNode): ReadonlyArray<ReactElement<Props>> => {
  if (!isValidElement<Props>(node)) return [];

  return [node, ...Children.toArray(node.props.children).flatMap(elements)];
};

const model = (id: string, name: string, isDefault = false) =>
  Model.make({
    id: ModelId.make(id),
    name,
    description: null,
    efforts: [],
    defaultEffort: null,
    isDefault,
  });

const OPUS = model("opus", "Opus 5.5", true);

const SONNET = model("sonnet", "Sonnet 5.5");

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

const report = (statuses: Readonly<Record<string, HarnessStatus>>) =>
  HostHarnesses.make({
    harnesses: Object.entries(statuses).map(([harness, status]) => available(harness, status)),
    checkedAt: "2026-12-15T09:00:00Z",
  });

const READY = report({ claude: "ready", codex: "ready", opencode: "needs-sign-in" });

/** A Host whose last Claude Code session ran Sonnet; ids differ per test, as the Model cache is shared. */
const host = (hostId: string, hostName = hostId): SheetHost => ({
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
  sessions: [
    {
      workspaceId: `${hostId}-w`,
      harness: "claude",
      model: "sonnet",
      updatedAt: "2026-12-14T09:00:00Z",
    },
  ],
  capabilities: ["session.plan-mode"],
});

interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
}

const deferred = <T>(): Deferred<T> => {
  let resolve: (value: T) => void = () => undefined;

  const promise = new Promise<T>((yes) => {
    resolve = yes;
  });

  return { promise, resolve };
};

const listed = (harness: HarnessKind) =>
  HarnessModels.make({
    harness,
    models: harness === "claude" ? [OPUS, SONNET] : [],
    switchesModel: true,
    backgroundsCommands: false,
    runsShellCommands: false,
    fetchedAt: Timestamp.make("2026-12-15T09:00:00Z"),
  });

/**
 * The Host API: availability answers from `reports` (a function may hold or refuse it), Models
 * answer at once unless held, and each dispatched StartSession is kept.
 */
const fakeApi = (
  reports: Readonly<Record<string, () => Promise<HostHarnesses>>>,
  holdModels = false
) => {
  const asked: Array<string> = [];
  const checks: Array<string> = [];
  const held: Array<() => void> = [];
  const started: Array<Command> = [];

  return {
    asked,
    checks,
    started,
    answerModels: () => {
      for (const answer of held.splice(0)) answer();
    },
    api: {
      availability: (hostId: string) => {
        checks.push(hostId);
        const answer = reports[hostId];

        return answer === undefined ? Promise.reject(new Error("unknown host")) : answer();
      },
      models: (hostId: string, harness: HarnessKind) => {
        asked.push(`${hostId}/${harness}`);

        if (!holdModels) return Promise.resolve(listed(harness));

        return new Promise<HarnessModels>((resolve) => held.push(() => resolve(listed(harness))));
      },
      dispatch: async (_hostId: string, _id: CommandId, command: Command) => {
        started.push(command);
      },
    },
  };
};

const memoryStore = {
  load: async () => null,
  save: async () => undefined,
};

/** The mounted screen state: the session, the chip's sheet, and the permission chip as rendered. */
const open = (fake: ReturnType<typeof fakeApi>, hosts: () => ReadonlyArray<SheetHost>) =>
  mount(() => {
    const session = useNewSession({
      hosts: hosts(),
      api: fake.api,
      connectionFor: () => null,
      onStarted: () => undefined,
      draftStore: memoryStore,
      permissionModeStore: memoryStore,
    });

    const sheet = useStartSheet(session.choice, session.permission);
    const chip = PermissionChip(permissionChipProps(session.permission));

    return { session, sheet, chip };
  });

/** Each card's caption, as `HarnessChoice` lays the cards out (keyboard down). */
const captions = (session: ReturnType<typeof useNewSession>) => {
  const cards = HarnessChoice({ session, columns: 1 });

  if (!isValidElement<Parameters<typeof HarnessCards>[0]>(cards)) return {};

  return Object.fromEntries(
    elements(HarnessCards(cards.props)).flatMap((e) =>
      e.props.option === undefined || e.props.caption === undefined
        ? []
        : [[e.props.option.kind, e.props.caption] as const]
    )
  );
};

const startedWith = (command: Command | undefined) =>
  command !== undefined && Predicate.isTagged(command, "StartSession")
    ? { harness: command.harness, model: command.model, permissionMode: command.permissionMode }
    : null;

const typeAndSend = async (screen: ReturnType<typeof open>) => {
  screen.current().session.draft.setText("Fix the relay");
  await screen.settle();
  await screen.current().session.send();
};

describe("a new session, mounted", () => {
  test("an unselected card shows its own pick, and tapping it starts on exactly that", async () => {
    const fake = fakeApi({ "round-trip": async () => READY });
    const screen = open(fake, () => [host("round-trip")]);

    await screen.settle();
    // Claude Code opens on Sonnet, the last-used Model; pick Opus, then switch to Codex.
    screen.current().session.choice.setModel(OPUS);
    screen.current().session.choice.setHarness("codex");
    await screen.settle();

    expect(captions(screen.current().session).claude).toBe("Opus 5.5");

    screen.current().session.choice.setHarness("claude");
    await typeAndSend(screen);

    expect(startedWith(fake.started[0])).toMatchObject({ harness: "claude", model: "opus" });
  });

  test("Check again and a reconnect keep a listed Harness that can't start, and Send stays off", async () => {
    let connected = true;
    const fake = fakeApi({ keeps: async () => READY });
    const screen = open(fake, () => [{ ...host("keeps"), connected }]);

    await screen.settle();
    screen.current().session.choice.setHarness("opencode");
    screen.current().session.draft.setText("Fix the relay");
    await screen.settle();
    screen.current().session.choice.refresh();
    await screen.settle();
    connected = false;
    screen.rerender();
    connected = true;
    screen.rerender();
    await screen.settle();
    await screen.current().session.send();

    const { session } = screen.current();

    expect(fake.checks).toEqual(["keeps", "keeps", "keeps"]);
    expect([session.choice.harness, session.blocker?.kind, session.why]).toEqual([
      "opencode",
      "setup",
      "OpenCode can't start yet",
    ]);
    expect(fake.started).toEqual([]);
  });

  test("while the last-used Model is being listed, the card and chip say so, then name it", async () => {
    const fake = fakeApi({ pending: async () => READY }, true);
    const screen = open(fake, () => [host("pending")]);

    await screen.settle();

    expect([captions(screen.current().session).claude, screen.current().sheet?.label]).toEqual([
      "Checking models…",
      "Checking models…",
    ]);

    fake.answerModels();
    await screen.settle();

    expect([captions(screen.current().session).claude, screen.current().sheet?.label]).toEqual([
      "Sonnet 5.5",
      "Sonnet 5.5",
    ]);
  });

  test("picking another Host asks for its Models only from its own report", async () => {
    const answer = deferred<HostHarnesses>();

    const fake = fakeApi({
      "host-a": async () => READY,
      "host-b": () => answer.promise,
    });

    const b = host("host-b");
    const screen = open(fake, () => [host("host-a"), b]);

    await screen.settle();
    screen.current().session.pick({ hostId: "host-b", workspaceId: "host-b-w" });
    await screen.settle();

    const waiting = screen.current().session;

    expect([waiting.choice.load.kind, waiting.choice.harness, waiting.cards]).toEqual([
      "loading",
      null,
      [],
    ]);

    answer.resolve(report({ claude: "not-installed", codex: "not-installed", opencode: "ready" }));
    await screen.settle();

    expect(fake.asked.filter((a) => a.startsWith("host-b/"))).toEqual(["host-b/opencode"]);
    expect(screen.current().session.choice.harness).toBe("opencode");
  });

  test.each([true, false])(
    "a failed check offers Check again (keyboard up: %p), which checks and recovers",
    async (typing) => {
      let answer: () => Promise<HostHarnesses> = async () => {
        throw new Error("timed out");
      };

      const fake = fakeApi({ failing: () => answer() });
      const screen = open(fake, () => [host("failing")]);

      await screen.settle();
      screen.current().session.draft.setText("Fix the relay");
      await screen.settle();

      const { session } = screen.current();

      expect(session.blocker).toEqual({
        kind: "failed",
        line: "Couldn't check harnesses: timed out",
      });

      const shown = Blocker({
        blocker: session.blocker,
        typing,
        onCheckAgain: session.choice.refresh,
        onPlace: () => undefined,
      });

      const checkAgain = elements(shown).find((e) => e.props.testID === "blocker-check-again");

      answer = async () => READY;
      checkAgain?.props.onPress?.();
      await screen.settle();

      expect(fake.checks).toEqual(["failing", "failing"]);
      expect([screen.current().session.choice.harness, screen.current().session.why]).toEqual([
        "claude",
        null,
      ]);
    }
  );

  test("a mode tapped on the permission chip is the mode StartSession carries", async () => {
    const fake = fakeApi({ chip: async () => READY });
    const screen = open(fake, () => [host("chip")]);

    await screen.settle();

    const press = (testID: string) =>
      elements(screen.current().chip)
        .find((e) => e.props.testID === testID)
        ?.props.onPress?.();

    press("permission-mode");
    const fullAccess = elements(screen.current().chip).find((e) => e.props.title === "Full access");

    fullAccess?.props.onPress?.();
    await typeAndSend(screen);

    expect(startedWith(fake.started[0])).toMatchObject({ permissionMode: "full-access" });
  });
});
