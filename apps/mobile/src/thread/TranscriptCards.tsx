/**
 * Polaris-authored cards (DESIGN.md): what Polaris puts into a Turn is a card on raised with the
 * Constellation mark, never the user's prompt bubble. Desktop: constellation/ui/cards.tsx.
 */
import { mobileType } from "@polaris/ui/tokens";
import { type ReactNode, useState } from "react";
import { Pressable, Text, View } from "react-native";
import Svg, { Rect } from "react-native-svg";
import { TaskGlyph } from "../constellation/glyphs.tsx";
import { type MobileColours, themedStyles, useTheme } from "../theme/index.ts";
import { CONTENT_TEXT_SCALE } from "../theme/textScale.ts";
import {
  type BriefCardModel,
  briefFold,
  type DigestCardModel,
  foldOnClaim,
  type Look,
  type PromptCard,
  type TranscriptCards,
} from "./constellationCards.ts";
import type { ThreadRow } from "./rows.ts";

const BRIGHT: ReadonlyArray<readonly [number, number]> = [
  [2, 7],
  [3, 6],
  [3, 7],
  [3, 8],
  [4, 7],
  [6, 13],
  [7, 12],
  [7, 13],
  [7, 14],
  [8, 13],
  [9, 3],
  [10, 3],
  [11, 1],
  [11, 2],
  [11, 3],
  [11, 4],
  [11, 5],
  [12, 3],
  [13, 3],
  [14, 11],
];

const DIM: ReadonlyArray<readonly [number, number]> = [
  [5, 10],
  [6, 6],
  [8, 4],
  [10, 12],
  [12, 12],
];

/** Three stars joined by dotted lines, in Starlight: the graph is Polaris's own work. */
const ConstellationMark = ({ size = 14 }: { readonly size?: number }) => {
  const { colours } = useTheme();

  return (
    <Svg width={size} height={size} viewBox="0 0 16 16">
      {BRIGHT.map(([x, y]) => (
        <Rect key={`b${x}.${y}`} x={x} y={y} width={1} height={1} fill={colours.starlight} />
      ))}
      {DIM.map(([x, y]) => (
        <Rect
          key={`d${x}.${y}`}
          x={x}
          y={y}
          width={1}
          height={1}
          fill={colours.starlight}
          opacity={0.4}
        />
      ))}
    </Svg>
  );
};

const lookColour = (colours: MobileColours, look: Look): string =>
  ({
    plain: colours.textDefault,
    subtle: colours.textSubtle,
    sha: colours.textSubtle,
    "needs-you": colours.needsYouText,
    failed: colours.failedText,
    accepted: colours.acceptedText,
  })[look];

/** A Lead's digest Turn: "{name} · N updates sent to the lead", one line per settle or question. */
export const DigestCard = ({ card }: { readonly card: DigestCardModel }) => {
  const styles = useStyles();
  const { colours } = useTheme();

  return (
    <View style={styles.card} testID="digest-card">
      <View style={styles.head}>
        <ConstellationMark />
        <Text style={styles.title} numberOfLines={2} maxFontSizeMultiplier={CONTENT_TEXT_SCALE}>
          {card.name}
          <Text style={styles.titleRest}> · {card.count}</Text>
        </Text>
        <Text style={styles.aside} maxFontSizeMultiplier={CONTENT_TEXT_SCALE}>
          {card.at}
        </Text>
      </View>
      <View style={styles.lines}>
        {card.lines.map((line) => (
          <View key={line.key} style={styles.line}>
            <View style={styles.glyph}>
              <TaskGlyph tone={line.glyph} harness={null} gate={false} onCard />
            </View>
            <Text
              style={[styles.id, { color: lookColour(colours, line.idLook) }]}
              numberOfLines={1}
              maxFontSizeMultiplier={CONTENT_TEXT_SCALE}
            >
              {line.taskId ?? ""}
            </Text>
            <Text style={styles.body} maxFontSizeMultiplier={CONTENT_TEXT_SCALE}>
              {line.spans.map((span, n) => (
                <Text
                  // The spans of one line never reorder.
                  key={n}
                  style={[
                    { color: lookColour(colours, span.look) },
                    span.look === "sha" ? styles.mono : null,
                  ]}
                >
                  {span.text}
                </Text>
              ))}
            </Text>
          </View>
        ))}
      </View>
    </View>
  );
};

const Fact = ({ label, children }: { readonly label: string; readonly children: string }) => {
  const styles = useStyles();

  return (
    <View style={styles.fact}>
      <Text style={styles.factLabel} maxFontSizeMultiplier={CONTENT_TEXT_SCALE}>
        {label}
      </Text>
      <Text style={[styles.factValue, styles.mono]} maxFontSizeMultiplier={CONTENT_TEXT_SCALE}>
        {children}
      </Text>
    </View>
  );
};

/** A worker's brief: "Brief from {lead}", its Task, Area, branch and base, accepted deps, text. */
export const BriefCard = ({ card }: { readonly card: BriefCardModel }) => {
  const styles = useStyles();
  const [held, setFold] = useState(() => briefFold(card.folded));
  const fold = foldOnClaim(held, card.folded);

  // A Claim arriving while the card is mounted folds it, as React adjusts state from a prop.
  if (fold !== held) setFold(fold);
  const { folded } = fold;
  const setFolded = (next: boolean) => setFold({ ...fold, folded: next });
  const title = `Brief from ${card.leadTitle}`;

  if (folded)
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: false }}
        accessibilityLabel={`${title}, task ${card.taskId}`}
        onPress={() => setFolded(false)}
        style={({ pressed }) => [styles.card, styles.foldedCard, pressed && styles.pressed]}
        testID="brief-card"
      >
        <ConstellationMark />
        <Text style={styles.foldedTitle} maxFontSizeMultiplier={CONTENT_TEXT_SCALE}>
          {title}
        </Text>
        <Text
          style={styles.foldedRest}
          numberOfLines={1}
          maxFontSizeMultiplier={CONTENT_TEXT_SCALE}
        >
          · task {card.taskId}
          {card.area === "" ? "" : ` · ${card.area}`}
        </Text>
        <Text style={styles.chevron}>›</Text>
      </Pressable>
    );

  return (
    <View style={styles.card} testID="brief-card">
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: true }}
        accessibilityLabel={`${title}, task ${card.taskId}`}
        onPress={() => setFolded(true)}
        style={styles.head}
      >
        <ConstellationMark />
        <Text style={styles.title} numberOfLines={1} maxFontSizeMultiplier={CONTENT_TEXT_SCALE}>
          {title}
        </Text>
        <Text style={styles.aside} maxFontSizeMultiplier={CONTENT_TEXT_SCALE}>
          Task {card.taskId}
        </Text>
      </Pressable>
      <View style={styles.facts}>
        {card.area === "" ? null : <Fact label="Area">{card.area}</Fact>}
        <Fact label="Branch">{card.branch}</Fact>
        {card.accepted.length === 0 ? null : (
          <View style={styles.fact}>
            <Text style={styles.factLabel} maxFontSizeMultiplier={CONTENT_TEXT_SCALE}>
              After
            </Text>
            <View style={styles.after}>
              <View style={styles.acceptedDot} />
              <Text style={styles.factValue} maxFontSizeMultiplier={CONTENT_TEXT_SCALE}>
                {card.accepted.join(", ")} accepted
              </Text>
            </View>
          </View>
        )}
      </View>
      <Text style={styles.brief} selectable maxFontSizeMultiplier={CONTENT_TEXT_SCALE}>
        {card.brief}
      </Text>
    </View>
  );
};

/** A Turn's Polaris-authored prompt, in place of its bubble. */
export const PromptCardView = ({ card }: { readonly card: PromptCard }) => {
  const styles = useStyles();

  return (
    <View style={styles.slot}>
      {card.kind === "digest" ? <DigestCard card={card.card} /> : <BriefCard card={card.card} />}
    </View>
  );
};

/** A steered digest, where its steer landed in the Turn. */
export const SteeredDigestView = ({ card }: { readonly card: DigestCardModel }) => {
  const styles = useStyles();

  return (
    <View style={styles.steered}>
      <DigestCard card={card} />
    </View>
  );
};

/** The card a row shows in place of its bubble: a digest or Brief prompt, a steered digest. */
export const cardRow = (cards: TranscriptCards, row: ThreadRow): ReactNode => {
  if (row.kind === "prompt") {
    const card = cards.prompts.get(row.turnId);

    return card === undefined ? null : <PromptCardView card={card} />;
  }

  const steered = row.kind === "steered" ? cards.steers.get(row.key) : undefined;

  return steered === undefined ? null : <SteeredDigestView card={steered} />;
};

const useStyles = themedStyles(
  (colours) =>
    ({
      slot: { marginBottom: 18 },
      steered: { marginBottom: 8 },
      card: {
        borderRadius: 12,
        borderWidth: 1,
        borderColor: colours.hairline,
        backgroundColor: colours.raised,
      },
      pressed: { transform: [{ scale: 0.97 }] },
      head: {
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        paddingHorizontal: 14,
        paddingTop: 12,
        paddingBottom: 8,
      },
      title: { ...mobileType.label, flex: 1, minWidth: 0, color: colours.textStrong },
      titleRest: { fontWeight: "400", color: colours.textSubtle },
      aside: { ...mobileType.footnote, color: colours.textSubtle, fontVariant: ["tabular-nums"] },
      lines: { paddingBottom: 8 },
      line: {
        flexDirection: "row",
        alignItems: "flex-start",
        gap: 10,
        minHeight: 28,
        paddingHorizontal: 14,
        paddingVertical: 4,
      },
      glyph: { height: 20, justifyContent: "center" },
      id: { ...mobileType.index, lineHeight: 20, minWidth: 24, maxWidth: 72 },
      body: { ...mobileType.subhead, lineHeight: 20, flex: 1, minWidth: 0 },
      mono: { fontFamily: mobileType.index.fontFamily },
      facts: { gap: 2, paddingHorizontal: 14, paddingBottom: 8 },
      fact: { flexDirection: "row", gap: 12 },
      factLabel: { ...mobileType.footnote, lineHeight: 20, width: 52, color: colours.textSubtle },
      factValue: {
        ...mobileType.footnote,
        lineHeight: 20,
        flexShrink: 1,
        color: colours.textDefault,
      },
      after: { flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1 },
      acceptedDot: { width: 7, height: 7, borderRadius: 4, backgroundColor: colours.accepted },
      brief: {
        ...mobileType.subhead,
        lineHeight: 20,
        paddingHorizontal: 14,
        paddingBottom: 14,
        color: colours.textDefault,
      },
      foldedCard: {
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        minHeight: 44,
        paddingHorizontal: 14,
      },
      foldedTitle: { ...mobileType.label, flexShrink: 0, color: colours.textStrong },
      foldedRest: { ...mobileType.footnote, flex: 1, minWidth: 0, color: colours.textSubtle },
      chevron: { ...mobileType.subhead, color: colours.textSubtle },
    }) as const
);
