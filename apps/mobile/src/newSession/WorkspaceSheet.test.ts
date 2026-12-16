import { expect, mock, test } from "bun:test";
import { Children, isValidElement, type ReactElement, type ReactNode } from "react";
import type { MobileColours } from "../theme/appearance.ts";
import type { SheetHost } from "./model.ts";

interface HeaderProps {
  readonly children?: ReactNode;
  readonly numberOfLines?: number;
  readonly ellipsizeMode?: string;
}

const Stub = (): null => null;

// SAFETY: the styles only read colour names off it, and each one answers with a string.
const colours = new Proxy({}, { get: (_, key) => `colour:${String(key)}` }) as MobileColours;

// A mock.module of an already-mocked module keeps its first export set, so list every host.
void mock.module("react-native", () => ({
  Settings: { get: () => undefined },
  ActivityIndicator: Stub,
  Linking: { openURL: async () => undefined },
  ScrollView: Stub,
  Keyboard: { dismiss: () => undefined },
  Pressable: Stub,
  StyleSheet: { create: <T>(styles: T) => styles, hairlineWidth: 1 },
  Platform: { OS: "ios", select: <T>(o: { ios?: T }) => o.ios },
  Switch: Stub,
  Text: Stub,
  TextInput: Stub,
  View: Stub,
  useWindowDimensions: () => ({ width: 390, height: 844, fontScale: 1, scale: 3 }),
}));

void mock.module("../hosts/StateDot.tsx", () => ({ StateDot: Stub, stateLineColour: () => "" }));

void mock.module("../sheet", () => ({
  // Its own stub: a test tells a sheet from a View to see whether it is open.
  FormSheet: (): null => null,
  StatusFooter: "StatusFooter",
  SheetHeader: Stub,
  SheetKicker: Stub,
  Well: Stub,
}));

void mock.module("../theme/index.ts", () => ({
  themedStyles:
    <T>(factory: (c: MobileColours) => T) =>
    () =>
      factory(colours),
  useTheme: () => ({ colours }),
}));

const { HostGroup } = await import("./WorkspaceSheet.tsx");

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
  capabilities: [],
};

test("a long host name truncates in the middle so its distinguishing tail survives", () => {
  const header = findHeader(HostGroup({ host, target: null, onPick: () => undefined }));

  expect(header).not.toBeNull();
  expect(header?.props.numberOfLines).toBe(1);
  expect(header?.props.ellipsizeMode).toBe("middle");
  expect(header?.props.children).toBe("build-runner-shared-eu-west-2");
});
