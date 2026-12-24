/**
 * The workspace sheet (Paper MX-AQ, MR-4): the recent workspaces, then workspaces grouped by Host,
 * each Host with its Connection State dot and round trip, one not connected dimmed; then New worktree.
 */
import { mobileFont, mobileType } from "@polaris/ui/tokens";
import { Match } from "effect";
import { useEffect } from "react";
import { Keyboard, Pressable, StyleSheet, Switch, Text, View } from "react-native";
import { StateDot, stateLineColour } from "../hosts/StateDot.tsx";
import { MISSING_WORKSPACE } from "../home/model/format.ts";
import { FormSheet, SheetHeader, Well } from "../sheet";
import { themedStyles, useTheme } from "../theme/index.ts";
import { CHROME_TEXT_SCALE, CONTENT_TEXT_SCALE } from "../theme/textScale.ts";
import {
  displayPath,
  pinnedWorkspaces,
  type RecentChip,
  type SheetHost,
  type Target,
} from "./model.ts";
import { SectionHeader } from "../typography/SectionHeader.tsx";

/** "4 ms" while connected; otherwise the state, as Hosts words it. */
export const hostReadout = (host: SheetHost): string =>
  Match.value(host.state).pipe(
    Match.when("connected", () =>
      host.latencyMs === null ? "connected" : `${Math.round(host.latencyMs)} ms`
    ),
    Match.when("needs-attention", () => "needs attention"),
    Match.orElse((state) => state)
  );

export const HostGroup = ({
  host,
  target,
  onPick,
}: {
  readonly host: SheetHost;
  readonly target: Target | null;
  readonly onPick: (target: Target) => void;
}) => {
  const styles = useStyles();
  const { colours } = useTheme();
  const workspaces = pinnedWorkspaces(host);
  const off = !host.connected;

  return (
    <View style={styles.group}>
      <View style={styles.kicker}>
        <SectionHeader style={styles.hostName} numberOfLines={1} ellipsizeMode="middle">
          {host.hostName}
        </SectionHeader>
        {off ? <StateDot state={host.state} /> : null}
        <Text
          maxFontSizeMultiplier={CHROME_TEXT_SCALE}
          style={[styles.readout, off ? { color: stateLineColour(host.state, colours) } : null]}
        >
          {hostReadout(host)}
        </Text>
      </View>
      <Well style={styles.well}>
        {workspaces.length === 0 ? (
          <Text style={styles.empty}>
            {host.workspaces.length === 0 ? "No workspaces" : "No pinned workspaces"} on{" "}
            {host.hostName}
          </Text>
        ) : (
          workspaces.map((w, i) => {
            const unavailable = off || w.missing;
            const on = target?.hostId === host.hostId && target.workspaceId === w.id;

            return (
              <Pressable
                key={w.id}
                style={[styles.row, i === 0 ? null : styles.rule]}
                disabled={unavailable}
                onPress={() => onPick({ hostId: host.hostId, workspaceId: w.id })}
                accessibilityRole="button"
                accessibilityState={{ selected: on, disabled: unavailable }}
              >
                <View style={styles.rowText}>
                  <Text style={[styles.name, unavailable && styles.dim]} numberOfLines={1}>
                    {w.name}
                  </Text>
                  <Text style={styles.path} numberOfLines={1} ellipsizeMode="middle">
                    {displayPath(w.path, host.homeDir)}
                    {w.isGitRepo ? "" : " · not a git repo"}
                  </Text>
                  {w.missing ? <Text style={styles.path}>{MISSING_WORKSPACE}</Text> : null}
                </View>
                <Text style={[styles.check, on ? null : styles.hidden]}>✓</Text>
              </Pressable>
            );
          })
        )}
      </Well>
    </View>
  );
};

/** The workspaces of the newest sessions, above the Hosts (MR-4 moved them here from a row). */
export const RecentGroup = ({
  recents,
  hosts,
  onPick,
}: {
  readonly recents: ReadonlyArray<RecentChip>;
  readonly hosts: ReadonlyArray<SheetHost>;
  readonly onPick: (target: Target) => void;
}) => {
  const styles = useStyles();

  if (recents.length === 0) return null;

  return (
    <View style={styles.group} testID="recent-workspaces">
      <View style={styles.kicker}>
        <SectionHeader style={styles.hostName}>Recent</SectionHeader>
      </View>
      <Well style={styles.well}>
        {recents.map((chip, i) => {
          const host = hosts.find((h) => h.hostId === chip.target.hostId);
          const workspace = host?.workspaces.find((w) => w.id === chip.target.workspaceId);

          const missing = workspace?.missing ?? false;

          const path =
            workspace === undefined ? "" : displayPath(workspace.path, host?.homeDir ?? null);

          return (
            <Pressable
              key={`${chip.target.hostId}/${chip.target.workspaceId}`}
              style={[styles.row, i === 0 ? null : styles.rule]}
              disabled={missing}
              onPress={() => onPick(chip.target)}
              accessibilityRole="button"
              accessibilityState={{ disabled: missing }}
            >
              <View style={styles.rowText}>
                <Text style={[styles.name, missing && styles.dim]} numberOfLines={1}>
                  {chip.name}
                </Text>
                <Text style={styles.path} numberOfLines={1} ellipsizeMode="middle">
                  {host === undefined ? path : `${host.hostName} · ${path}`}
                </Text>
                {missing ? <Text style={styles.path}>{MISSING_WORKSPACE}</Text> : null}
              </View>
            </Pressable>
          );
        })}
      </Well>
    </View>
  );
};

export const WorkspaceSheet = ({
  open,
  onClose,
  hosts,
  target,
  onPick,
  recents = [],
  worktree,
}: {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly hosts: ReadonlyArray<SheetHost>;
  readonly target: Target | null;
  readonly onPick: (target: Target) => void;
  /** The recent workspaces, leaving out the chosen one; listed first. */
  readonly recents?: ReadonlyArray<RecentChip>;
  /** New worktree for the chosen workspace; null when none is chosen. */
  readonly worktree: {
    readonly on: boolean;
    readonly caption: string;
    readonly enabled: boolean;
    readonly onChange: (on: boolean) => void;
  } | null;
}) => {
  const styles = useStyles();
  const { colours } = useTheme();

  // Nothing here is typed: the composer's keyboard goes down rather than hide New worktree.
  useEffect(() => {
    if (open) Keyboard.dismiss();
  }, [open]);

  return (
    <FormSheet open={open} onClose={onClose} detents={["large"]}>
      <SheetHeader title="Workspace" onClose={onClose} />
      <RecentGroup
        recents={recents}
        hosts={hosts}
        onPick={(next) => {
          onPick(next);
          onClose();
        }}
      />
      {hosts.map((host) => (
        <HostGroup
          key={host.hostId}
          host={host}
          target={target}
          onPick={(next) => {
            onPick(next);
            onClose();
          }}
        />
      ))}
      {worktree === null ? null : (
        <Well style={styles.worktree}>
          <View style={styles.rowText}>
            <Text style={styles.name}>New worktree</Text>
            <Text
              style={styles.caption}
              numberOfLines={2}
              maxFontSizeMultiplier={CONTENT_TEXT_SCALE}
            >
              {worktree.caption}
            </Text>
          </View>
          <Switch
            value={worktree.on}
            onValueChange={worktree.onChange}
            disabled={!worktree.enabled}
            accessibilityLabel="New worktree"
            trackColor={{ true: colours.textDefault, false: colours.rowSelected }}
            thumbColor={worktree.on ? colours.ground : colours.textSubtle}
            ios_backgroundColor={colours.rowSelected}
          />
        </Well>
      )}
    </FormSheet>
  );
};

const useStyles = themedStyles((colours) => ({
  group: { gap: 8 },
  // A long host name keeps its line; the state and readout wrap under it rather than squeeze it.
  kicker: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: 6,
    rowGap: 2,
    paddingHorizontal: 8,
    paddingTop: 6,
  },
  hostName: { flex: 1, flexShrink: 1 },
  readout: { fontFamily: mobileFont.mono, fontSize: 11, lineHeight: 14, color: colours.textSubtle },
  well: { paddingVertical: 0, paddingHorizontal: 0, gap: 0 },
  dim: { color: colours.textSubtle },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 58,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  rule: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colours.hairline },
  rowText: { flex: 1, minWidth: 0, gap: 3 },
  name: { ...mobileType.heading, fontWeight: "500", color: colours.textStrong },
  path: { fontFamily: mobileFont.mono, fontSize: 11, lineHeight: 14, color: colours.textSubtle },
  caption: { fontFamily: mobileFont.mono, fontSize: 11, lineHeight: 15, color: colours.textSubtle },
  check: { ...mobileType.label, color: colours.textStrong },
  hidden: { opacity: 0 },
  empty: { ...mobileType.footnote, color: colours.textSubtle, padding: 14 },
  worktree: { flexDirection: "row", alignItems: "center", gap: 12, marginTop: 6 },
}));
