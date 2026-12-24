import { expect, mock, test } from "bun:test";
import { Predicate } from "effect";
import { Children, isValidElement, type ReactElement, type ReactNode } from "react";
import type { MobileColours } from "../theme/appearance.ts";
import { withWorkspace, Workspace, WorkspaceId } from "@polaris/protocol";
import { sheetStubs } from "../sheet/sheetStubs.testing.ts";
import type { SheetHost } from "./model.ts";

interface HeaderProps {
  readonly children?: ReactNode;
  readonly numberOfLines?: number;
  readonly ellipsizeMode?: string;
  readonly disabled?: boolean;
}

const Stub = (): null => null;

const Pressable = (): null => null;

// SAFETY: the styles only read colour names off it, and each one answers with a string.
const colours = new Proxy({}, { get: (_, key) => `colour:${String(key)}` }) as MobileColours;

// A mock.module of an already-mocked module keeps its first export set, so list every host.
void mock.module("react-native", () => ({
  AccessibilityInfo: { announceForAccessibility: () => undefined },
  Settings: { get: () => undefined },
  ActivityIndicator: Stub,
  Linking: { openURL: async () => undefined },
  ScrollView: Stub,
  Keyboard: { dismiss: () => undefined },
  Pressable,
  StyleSheet: { create: <T>(styles: T) => styles, hairlineWidth: 1 },
  Platform: { OS: "ios", select: <T>(o: { ios?: T }) => o.ios },
  Switch: Stub,
  Text: Stub,
  TextInput: Stub,
  View: Stub,
  useWindowDimensions: () => ({ width: 390, height: 844, fontScale: 1, scale: 3 }),
}));

void mock.module("../hosts/StateDot.tsx", () => ({ StateDot: Stub, stateLineColour: () => "" }));

void mock.module("../sheet", () => sheetStubs);

void mock.module("../theme/index.ts", () => ({
  themedStyles:
    <T>(factory: (c: MobileColours) => T) =>
    () =>
      factory(colours),
  useTheme: () => ({ colours }),
}));

const { HostGroup, RecentGroup } = await import("./WorkspaceSheet.tsx");

const { SectionHeader } = await import("../typography/SectionHeader.tsx");

const findHeader = (node: ReactNode): ReactElement<HeaderProps> | null => {
  if (!isValidElement<HeaderProps>(node)) return null;

  if (node.type === SectionHeader) return node;

  for (const child of Children.toArray(node.props.children)) {
    const found = findHeader(child);

    if (found !== null) return found;
  }

  return null;
};

const host: SheetHost = {
  hostId: "h1",
  hostName: "build-runner-shared-eu-west-2",
  connected: true,
  state: "connected",
  latencyMs: 4,
  route: null,
  homeDir: null,
  workspaces: [],
  sessions: [],
  forkable: null,
  capabilities: [],
};

test("a long host name truncates in the middle so its distinguishing tail survives", () => {
  const header = findHeader(HostGroup({ host, target: null, onPick: () => undefined }));

  expect(header).not.toBeNull();
  expect(header?.props.numberOfLines).toBe(1);
  expect(header?.props.ellipsizeMode).toBe("middle");
  expect(header?.props.children).toBe("build-runner-shared-eu-west-2");
});

const workspace = (id: string, missing: boolean) =>
  new Workspace({
    id: WorkspaceId.make(id),
    path: `/code/${id}`,
    name: id,
    isGitRepo: true,
    worktreeRoot: `/code/${id}.worktrees`,
    hidden: false,
    missing,
    registeredAt: "2026-10-01T00:00:00.000Z",
  });

const words = (node: ReactNode): string => {
  if (isValidElement<HeaderProps>(node))
    return Children.toArray(node.props.children).map(words).join("");

  return Predicate.isString(node) ? node : "";
};

/** Each row's words after its name, and whether it can be picked. */
const rows = (node: ReactNode): ReadonlyArray<readonly [string, boolean]> => {
  if (!isValidElement<HeaderProps>(node)) return [];

  if (node.type === Pressable) return [[words(node), node.props.disabled !== true]];

  return Children.toArray(node.props.children).flatMap(rows);
};

test("a Host lists its pinned workspaces in the user's order, and says when none is (ENG-1755)", () => {
  const placed = (id: string, position: number, hidden = false) =>
    withWorkspace(workspace(id, false), { position, hidden });

  const group = (...workspaces: ReadonlyArray<Workspace>) =>
    HostGroup({ host: { ...host, workspaces }, target: null, onPick: () => undefined });

  const names = rows(group(placed("beta", 1), placed("off", 2, true), placed("alpha", 0)));

  expect(names.map(([text]) => /alpha|beta|off/.exec(text)?.[0])).toEqual(["alpha", "beta"]);
  expect(words(group(placed("off", 0, true)))).toContain("No pinned workspaces on");
  expect(words(group())).toContain("No workspaces on");
});

test("a workspace whose folder is gone says so and can't be picked, in Recent and on its Host", () => {
  const on = { ...host, workspaces: [workspace("gone", true), workspace("here", false)] };

  const recents = on.workspaces.map((w) => ({
    target: { hostId: "h1", workspaceId: w.id },
    name: w.name,
    hostName: null,
  }));

  const onPick = () => undefined;

  for (const group of [
    HostGroup({ host: on, target: null, onPick }),
    RecentGroup({ recents, hosts: [on], onPick }),
  ]) {
    const [gone, here] = rows(group);

    expect(gone?.[0]).toContain("Folder not found · background work paused");
    expect(gone?.[1]).toBe(false);
    expect(here?.[0]).not.toContain("Folder not found");
    expect(here?.[1]).toBe(true);
  }
});
