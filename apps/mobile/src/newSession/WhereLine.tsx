/**
 * Where a new session runs (Paper MR-4a/4b; the Desktop App's `WhereLine`): "Runs on {Host} in
 * {path}, in place." with each part tappable, and MR-4c's compact title while the keyboard is up.
 */
import type { Workspace } from "@polaris/protocol";
import { mobileType } from "@polaris/ui/tokens";
import { Pressable, Text } from "react-native";
import { themedStyles } from "../theme/index.ts";
import { CONTENT_TEXT_SCALE } from "../theme/textScale.ts";
import { displayPath, type SheetHost } from "./model.ts";

export interface Where {
  readonly host: SheetHost | null;
  readonly workspace: Workspace | null;
  readonly newWorktree: boolean;
}

/** The Desktop App's `placementPhrase`, without the base branch the phone doesn't know. */
export const placementPhrase = (newWorktree: boolean): string =>
  newWorktree ? "on a new worktree" : "in place";

/** Why there is no place to run yet; null when there is one. */
export const missingPlace = ({ host, workspace }: Where): string | null => {
  if (host === null) return "Add a workspace on the Mac first";

  return workspace === null ? "Choose a workspace" : null;
};

export const WhereLine = ({
  where,
  onPress,
}: {
  readonly where: Where;
  readonly onPress: (() => void) | undefined;
}) => {
  const styles = useStyles();
  const { host, workspace } = where;
  const missing = missingPlace(where);

  if (host === null || workspace === null)
    return (
      <Text style={styles.line} maxFontSizeMultiplier={CONTENT_TEXT_SCALE}>
        <Text style={styles.part} onPress={onPress} disabled={!onPress} accessibilityRole="button">
          {missing}
        </Text>
      </Text>
    );

  return (
    <Text style={styles.line} testID="where-line" maxFontSizeMultiplier={CONTENT_TEXT_SCALE}>
      Runs on{" "}
      <Text style={styles.part} onPress={onPress} disabled={!onPress} accessibilityRole="button">
        {host.hostName}
      </Text>{" "}
      in{" "}
      <Text style={styles.part} onPress={onPress} disabled={!onPress} accessibilityRole="button">
        {displayPath(workspace.path, host.homeDir)}
      </Text>
      ,{" "}
      <Text style={styles.part} onPress={onPress} disabled={!onPress} accessibilityRole="button">
        {placementPhrase(where.newWorktree)}
      </Text>
      .
    </Text>
  );
};

/** MR-4c: "New session" over "{Host} · {workspace} · in place", opening the workspace sheet. */
export const CompactTitle = ({
  where,
  onPress,
}: {
  readonly where: Where;
  readonly onPress: (() => void) | undefined;
}) => {
  const styles = useStyles();
  const { host, workspace } = where;

  const place =
    host === null || workspace === null
      ? missingPlace(where)
      : `${host.hostName} · ${workspace.name} · ${placementPhrase(where.newWorktree)}`;

  return (
    <Pressable
      style={styles.compact}
      onPress={onPress}
      disabled={!onPress}
      accessibilityRole="button"
      accessibilityLabel={`New session, ${place ?? ""}`}
    >
      <Text style={styles.title} numberOfLines={1} maxFontSizeMultiplier={CONTENT_TEXT_SCALE}>
        New session
      </Text>
      <Text
        style={[styles.subtitle, styles.dotted]}
        numberOfLines={1}
        ellipsizeMode="middle"
        maxFontSizeMultiplier={CONTENT_TEXT_SCALE}
      >
        {place}
      </Text>
    </Pressable>
  );
};

const useStyles = themedStyles((colours) => ({
  line: { ...mobileType.body, color: colours.textSubtle },
  part: {
    color: colours.textDefault,
    textDecorationLine: "underline",
    textDecorationStyle: "dotted",
    textDecorationColor: colours.textFaint,
  },
  compact: { flex: 1, minWidth: 0, alignItems: "center", gap: 2 },
  title: { ...mobileType.heading, fontWeight: "600", color: colours.textStrong },
  subtitle: { ...mobileType.footnote, color: colours.textSubtle },
  dotted: {
    textDecorationLine: "underline",
    textDecorationStyle: "dotted",
    textDecorationColor: colours.textFaint,
  },
}));
