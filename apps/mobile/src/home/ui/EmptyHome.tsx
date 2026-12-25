/**
 * Home with nothing to list: no Host yet and none reachable as MX-AV's raised horizon
 * (`StatePanel`); the first snapshot on its way, no agent sessions, or none in a workspace as
 * MX-C's wells on the ground.
 */
import { Decoration } from "../../theme/Decoration.tsx";
import { mobileType } from "@polaris/ui/tokens";
import type { ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import { themedStyles } from "../../theme/index.ts";
import { StatePanel } from "../../states/StatePanel.tsx";
import { EmptyView } from "../model/empty.ts";
import type { HomeEmpty, Unreachable } from "../model/home.ts";

type Styles = ReturnType<typeof useStyles>;

interface Copy {
  readonly title: string;
  readonly body: string;
  readonly action: { readonly label: string; readonly run: () => void } | null;
}

const useStyles = themedStyles((c) => ({
  // Home's list pads its rows by 10; the raised horizon spans the screen.
  bleed: { marginHorizontal: -10 },
  empty: {
    marginHorizontal: 10,
    paddingVertical: 20,
    paddingHorizontal: 18,
    gap: 8,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: c.hairline,
    backgroundColor: c.well,
  },
  title: { ...mobileType.title, color: c.textStrong },
  body: { ...mobileType.callout, color: c.textSubtle, maxWidth: 320 },
  action: {
    alignSelf: "flex-start",
    marginTop: 8,
    height: 36,
    paddingHorizontal: 18,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: c.hairline,
    backgroundColor: c.raised,
    justifyContent: "center",
  },
  actionLabel: { ...mobileType.label, color: c.textDefault },
  loading: { marginHorizontal: 10, gap: 6 },
  ghost: {
    height: 70,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: c.hairline,
    backgroundColor: c.well,
  },
}));

/** Quiet wells where rows will land; nothing moves, as only Working loops. */
export const LoadingWells = () => {
  const styles = useStyles();

  return (
    <View
      style={styles.loading}
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel="Loading agent sessions"
    >
      {[1, 0.6, 0.3].map((opacity) => (
        <Decoration key={opacity} alpha={opacity} style={styles.ghost} />
      ))}
    </View>
  );
};

/** Home's empties that raise the horizon (MX-AV): the screen drops its own foot horizon for them. */
export const raisesHorizon = (empty: HomeEmpty | null) =>
  empty === "no-hosts" || empty === "unreachable" || empty === "refused";

const UNREACHABLE_LINE = "Their agent sessions appear here as soon as one connects.";

/**
 * "Can't reach your hosts" (MX-AV): a Host's own failure in mono, else `line`; an amber
 * Reconnecting while Polaris still tries; See hosts.
 */
export const UnreachablePanel = ({
  unreachable,
  line,
  onHosts,
}: {
  readonly unreachable: Unreachable;
  readonly line: string;
  readonly onHosts: () => void;
}) => {
  const title = "Can't reach your hosts";
  const action = { label: "See hosts", onPress: onHosts };

  const panel =
    unreachable.failure === null
      ? { title, action, line }
      : { title, action, failure: unreachable.failure };

  if (!unreachable.reconnecting) return <StatePanel {...panel} />;

  return <StatePanel {...panel} reconnecting="Polaris keeps trying" />;
};

/** MX-C's well on the ground: a title, a line and an optional action. */
const Well = ({ copy, styles }: { readonly copy: Copy; readonly styles: Styles }) => (
  <View style={styles.empty}>
    <Text style={styles.title}>{copy.title}</Text>
    <Text style={styles.body}>{copy.body}</Text>
    {copy.action === null ? null : (
      <Pressable accessibilityRole="button" onPress={copy.action.run} style={styles.action}>
        <Text style={styles.actionLabel}>{copy.action.label}</Text>
      </Pressable>
    )}
  </View>
);

const Raised = ({
  children,
  styles,
}: {
  readonly children: ReactNode;
  readonly styles: Styles;
}) => <View style={styles.bleed}>{children}</View>;

export const EmptyHome = ({
  view,
  onLink,
  onHosts,
  onAll,
}: {
  readonly view: EmptyView;
  readonly onLink: () => void;
  readonly onHosts: () => void;
  readonly onAll: () => void;
}) => {
  const styles = useStyles();

  return EmptyView.$match(view, {
    NoHosts: () => (
      <Raised styles={styles}>
        <StatePanel
          title="No hosts yet"
          line="Link from Polaris on your Mac to see its hosts and agent sessions."
          action={{ label: "Link this iPhone", onPress: onLink, primary: true }}
        />
      </Raised>
    ),
    Loading: () => <LoadingWells />,
    Unreachable: ({ unreachable }) => (
      <Raised styles={styles}>
        <UnreachablePanel unreachable={unreachable} line={UNREACHABLE_LINE} onHosts={onHosts} />
      </Raised>
    ),
    // The Daemon said no: its words in mono, never wells that wait forever (18-2).
    Refused: ({ failure }) => (
      <Raised styles={styles}>
        <StatePanel
          title="Can't load agent sessions"
          {...(failure === null
            ? { line: "A host refused to list its agent sessions." }
            : { failure })}
          action={{ label: "See hosts", onPress: onHosts }}
        />
      </Raised>
    ),
    NoSessions: () => (
      <Well
        styles={styles}
        copy={{
          title: "No agent sessions yet",
          body: "Start one with New, or from Polaris on your Mac.",
          action: null,
        }}
      />
    ),
    NoMatches: () => (
      <Well
        styles={styles}
        copy={{
          title: "No matches",
          body: "No agent session's title, workspace or host has that.",
          action: null,
        }}
      />
    ),
    Filtered: ({ workspace }) => (
      <Well
        styles={styles}
        copy={{
          title: `Nothing in ${workspace ?? "this workspace"}`,
          body: "No agent sessions in this workspace right now.",
          action: { label: "All workspaces", run: onAll },
        }}
      />
    ),
  });
};
