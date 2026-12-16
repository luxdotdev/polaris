/**
 * The hero's meta line: a stale row's away state in its own Text, so a long Host or a huge diff
 * truncates the Turn and file counts, never the Connection State.
 */
import { mobileFont, mobileType } from "@polaris/ui/tokens";
import { Text, View } from "react-native";
import { grouped } from "../../home/model/format.ts";
import { themedStyles } from "../../theme/index.ts";
import { CONTENT_TEXT_SCALE } from "../../theme/textScale.ts";
import { heroLine, type QueueItem } from "./queue.ts";

export const HeroMeta = ({
  item,
  withHost,
  wraps,
}: {
  readonly item: QueueItem;
  readonly withHost: boolean;
  /** At accessibility sizes the counts move under the line instead of squeezing it. */
  readonly wraps: boolean;
}) => {
  const styles = useStyles();
  const files = item.turn?.files ?? null;
  const { away, detail } = heroLine(item, withHost);

  return (
    <View style={[styles.row, wraps ? styles.wraps : null]}>
      {away === null ? null : (
        <Text
          maxFontSizeMultiplier={CONTENT_TEXT_SCALE}
          style={[styles.meta, styles.away]}
          numberOfLines={1}
          ellipsizeMode="head"
        >
          {away}
        </Text>
      )}
      <Text
        maxFontSizeMultiplier={CONTENT_TEXT_SCALE}
        style={[styles.meta, styles.detail, wraps ? styles.whole : null]}
        numberOfLines={wraps ? 2 : 1}
        ellipsizeMode="middle"
      >
        {away === null ? detail : `· ${detail}`}
      </Text>
      {files === null ? null : (
        <>
          <Text maxFontSizeMultiplier={CONTENT_TEXT_SCALE} style={styles.added}>
            +{grouped(files.added)}
          </Text>
          <Text maxFontSizeMultiplier={CONTENT_TEXT_SCALE} style={styles.removed}>
            −{grouped(files.removed)}
          </Text>
        </>
      )}
    </View>
  );
};

const mono = { fontFamily: mobileFont.mono, fontSize: 12, lineHeight: 16 } as const;

const useStyles = themedStyles((c) => ({
  row: { flexDirection: "row", alignItems: "center", gap: 6 },
  wraps: { flexWrap: "wrap" },
  whole: { width: "100%" },
  meta: { ...mobileType.footnote, lineHeight: 18, color: c.textSubtle },
  /** Never shrinks below its words; a very long Host loses its head, the state word stays. */
  away: { flexShrink: 0, maxWidth: "60%" },
  detail: { flexShrink: 1 },
  added: { ...mono, color: c.diffAddedText },
  removed: { ...mono, color: c.diffRemovedText },
}));
