/**
 * A Subagent under the Turn that started it, read-only (ADR 0143): its moon in its own Harness's
 * hue, name and job, model and Harness, state, and its report, a few lines until its own button
 * opens it, so links in the report stay links.
 */
import type { HarnessKind } from "@polaris/protocol";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { Celestial, subagentMoon } from "../celestial";
import { currentModel, modelLabel } from "../composer/modelSheet.ts";
import { modelsFor } from "../composer/modelNames.ts";
import { harnessName } from "../home/model/format.ts";
import { Markdown, MarkdownLine } from "../markdown/index.ts";
import { themedStyles } from "../theme/index.ts";
import { CONTENT_TEXT_SCALE } from "../theme/textScale.ts";
import { subagentRowStyles } from "./subagentRowStyles.ts";
import type { SubagentLine } from "./subagents.ts";

const useStyles = themedStyles(subagentRowStyles);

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
  away = false,
}: {
  readonly line: SubagentLine;
  readonly hostId: string;
  /** The parent's Harness: a Harness's own Subagent runs on it and draws its moon in its hue. */
  readonly parentHarness: HarnessKind | undefined;
  /** The Host is away: its last known Working is stale, so the moon holds still. */
  readonly away?: boolean;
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
              working={!away && line.status === "working"}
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
        <View style={styles.report}>
          {open ? (
            <Markdown text={line.report} />
          ) : (
            <MarkdownLine text={line.report} style={styles.preview} numberOfLines={REPORT_LINES} />
          )}
          <Pressable
            style={styles.toggle}
            onPress={() => setOpen((was) => !was)}
            hitSlop={6}
            accessibilityRole="button"
            accessibilityState={{ expanded: open }}
          >
            <Text style={styles.toggleText} maxFontSizeMultiplier={CONTENT_TEXT_SCALE}>
              {open ? "Show less" : "Show full report"}
            </Text>
          </Pressable>
        </View>
      )}
    </View>
  );
};
