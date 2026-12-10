/**
 * A Subagent under the Turn that started it, read-only (ADR 0143): its moon in its own Harness's
 * hue, name and job, model and Harness, state, and its report, a few lines until opened.
 */
import type { HarnessKind } from "@polaris/protocol";
import { mobileType } from "@polaris/ui/tokens";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { Celestial, subagentMoon } from "../celestial";
import { currentModel, modelLabel } from "../composer/modelSheet.ts";
import { modelsFor } from "../composer/modelNames.ts";
import { harnessName } from "../home/model/format.ts";
import { Markdown, MarkdownLine } from "../markdown/index.ts";
import { type MobileColours, themedStyles } from "../theme/index.ts";
import { CONTENT_TEXT_SCALE } from "../theme/textScale.ts";
import type { SubagentLine } from "./subagents.ts";

const useStyles = themedStyles((colours) => makeStyles(colours));

/** Lines of the report shown before it is opened. */
const REPORT_LINES = 3;

/** "Opus 5.5 · Claude Code": its model as the Host last named it, then its Harness. */
const placeOf = (line: SubagentLine, hostId: string, harness: HarnessKind | null) => {
  const model =
    line.model === null || harness === null
      ? line.model
      : modelLabel(currentModel(modelsFor(hostId, harness, []), line.model), line.model);

  return [model, harness === null ? null : harnessName(harness)]
    .filter((part) => part !== null)
    .join(" · ");
};

export const SubagentRow = ({
  line,
  hostId,
  parentHarness,
}: {
  readonly line: SubagentLine;
  readonly hostId: string;
  /** The parent's Harness: a Harness's own Subagent runs on it and draws its moon in its hue. */
  readonly parentHarness: HarnessKind | undefined;
}) => {
  const styles = useStyles();
  const [open, setOpen] = useState(false);
  const harness = line.harness ?? parentHarness ?? null;
  const place = placeOf(line, hostId, harness);
  const failed = line.status === "failed";

  return (
    <View style={styles.well} accessibilityLabel={`Subagent ${line.name}, ${line.state}`}>
      <View style={styles.head}>
        <View style={styles.moon}>
          {harness === null ? null : (
            <Celestial
              body={subagentMoon(line.moon)}
              harness={harness}
              size={16}
              working={line.status === "working"}
            />
          )}
        </View>
        <Text style={styles.name} numberOfLines={1} maxFontSizeMultiplier={CONTENT_TEXT_SCALE}>
          {line.name}
        </Text>
        <Text style={styles.title} numberOfLines={1} maxFontSizeMultiplier={CONTENT_TEXT_SCALE}>
          {line.title}
        </Text>
        <Text
          style={[styles.state, failed ? styles.failed : null]}
          maxFontSizeMultiplier={CONTENT_TEXT_SCALE}
        >
          {line.state}
        </Text>
      </View>
      {place === "" ? null : (
        <Text style={styles.place} numberOfLines={1} maxFontSizeMultiplier={CONTENT_TEXT_SCALE}>
          {place}
        </Text>
      )}
      {line.report === null ? null : (
        <Pressable
          style={styles.report}
          onPress={() => setOpen((was) => !was)}
          accessibilityRole="button"
          accessibilityState={{ expanded: open }}
          accessibilityHint={open ? "Shows less of the report" : "Shows the whole report"}
        >
          {open ? (
            <Markdown text={line.report} />
          ) : (
            <MarkdownLine text={line.report} style={styles.preview} numberOfLines={REPORT_LINES} />
          )}
        </Pressable>
      )}
    </View>
  );
};

const makeStyles = (colours: MobileColours) =>
  ({
    well: {
      backgroundColor: colours.panel,
      borderColor: colours.hairline,
      borderWidth: 1,
      borderRadius: 14,
      paddingHorizontal: 12,
      paddingVertical: 8,
      marginBottom: 8,
      gap: 2,
    },
    head: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: 26 },
    moon: { width: 16, alignItems: "center" },
    name: { ...mobileType.subhead, fontWeight: "500", color: colours.textStrong, maxWidth: "45%" },
    title: { ...mobileType.footnote, color: colours.textSubtle, flex: 1 },
    state: { ...mobileType.index, color: colours.textFaint },
    failed: { color: colours.failedText },
    place: { ...mobileType.index, color: colours.textFaint, paddingLeft: 24 },
    report: {
      borderTopWidth: 1,
      borderTopColor: colours.hairline,
      marginTop: 6,
      paddingTop: 8,
      paddingLeft: 24,
    },
    preview: { ...mobileType.footnote, color: colours.textDefault },
  }) as const;
