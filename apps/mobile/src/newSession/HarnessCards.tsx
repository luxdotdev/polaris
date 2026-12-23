/**
 * The Harness choice under the composer (Paper MR-4a/4b; the Desktop App's `HarnessChoiceRow`):
 * a card per Harness, up to three, then Fork a turn; side by side in a wide column (four go two to a
 * row, so names fit) and compact rows in a narrow one.
 */
import type { HarnessKind } from "@polaris/protocol";
import { mobileType } from "@polaris/ui/tokens";
import type { ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import Svg, { Path } from "react-native-svg";
import { Celestial, sessionCelestial } from "../celestial";
import { themedStyles, useTheme } from "../theme/index.ts";
import { CONTENT_TEXT_SCALE } from "../theme/textScale.ts";
import { cardCaption, MAX_IN_ROW } from "./cards.ts";
import type { HarnessOption } from "./harness.ts";

const Check = ({ colour }: { readonly colour: string }) => (
  <Svg width={16} height={16} viewBox="0 0 16 16">
    <Path
      d="M3 8.5l3.2 3L13 4.5"
      fill="none"
      stroke={colour}
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </Svg>
);

/** Paper's fork glyph (artboard 4), the Desktop App's `ForkGlyph`. */
const ForkGlyph = ({ colour }: { readonly colour: string }) => (
  <Svg width={24} height={24} viewBox="0 0 24 24">
    <Path
      d="M7 7V10M17 7V10M12 12V17M6.5 2H7.5M6.5 7H7.5M9.5 4V5M4.5 4V5M16.5 2H17.5M16.5 7H17.5M19.5 4V5M14.5 4V5M11.5 17H12.5M11.5 22H12.5M14.5 19V20M9.5 19V20M9 12H15"
      fill="none"
      stroke={colour}
      strokeWidth={2}
      strokeLinecap="square"
    />
  </Svg>
);

interface CardProps {
  readonly mark: ReactNode;
  readonly title: string;
  readonly caption: string;
  readonly testID: string;
  readonly selected: boolean;
  /** Its own bordered card (the grid); otherwise a row in one well. */
  readonly boxed: boolean;
  readonly onSelect: () => void;
}

const Card = ({ mark, title, caption, testID, selected, boxed, onSelect }: CardProps) => {
  const styles = useStyles();
  const { colours } = useTheme();

  return (
    <Pressable
      onPress={onSelect}
      accessibilityRole="radio"
      accessibilityState={{ checked: selected }}
      accessibilityLabel={`${title}, ${caption}`}
      testID={testID}
      style={({ pressed }) => [
        styles.card,
        boxed ? styles.boxed : null,
        boxed && selected ? styles.boxedOn : null,
        !boxed && selected ? styles.rowOn : null,
        pressed ? styles.pressed : null,
      ]}
    >
      {mark}
      <View style={styles.text}>
        <Text
          style={[styles.title, selected ? styles.titleOn : null]}
          numberOfLines={1}
          maxFontSizeMultiplier={CONTENT_TEXT_SCALE}
        >
          {title}
        </Text>
        <Text style={styles.caption} numberOfLines={1} maxFontSizeMultiplier={CONTENT_TEXT_SCALE}>
          {caption}
        </Text>
      </View>
      {selected ? <Check colour={colours.textStrong} /> : null}
    </Pressable>
  );
};

const HarnessCard = ({
  option,
  ...rest
}: Pick<CardProps, "caption" | "selected" | "boxed" | "onSelect"> & {
  readonly option: HarnessOption;
}) => (
  <Card
    {...rest}
    mark={
      <Celestial
        body={sessionCelestial(null)}
        harness={option.kind}
        size={24}
        dormant={!option.startable}
      />
    }
    title={option.name}
    testID={`harness-${option.kind}`}
  />
);

export interface HarnessCardsProps {
  readonly options: ReadonlyArray<HarnessOption>;
  readonly chosen: HarnessKind | null;
  readonly columns: 1 | 2;
  /** The Model a tap on the card selects and Send dispatches, in the chip's words. */
  readonly labelFor: (kind: HarnessKind) => string;
  readonly onChoose: (kind: HarnessKind) => void;
  /** The Fork a turn card; null where the Host can't fork. */
  readonly fork: { readonly chosen: boolean; readonly onChoose: () => void } | null;
}

export const HarnessCards = ({
  options,
  chosen,
  columns,
  labelFor,
  onChoose,
  fork,
}: HarnessCardsProps) => {
  const styles = useStyles();
  const { colours } = useTheme();
  const grid = columns === 2;
  const four = options.length + (fork === null ? 0 : 1) > MAX_IN_ROW;
  const cell = grid ? [styles.cell, four ? styles.half : null] : null;

  return (
    <View accessibilityRole="radiogroup" style={grid ? styles.grid : styles.well}>
      {options.map((option) => (
        <View key={option.kind} style={cell}>
          <HarnessCard
            option={option}
            caption={cardCaption(option, labelFor(option.kind))}
            selected={option.kind === chosen}
            boxed={grid}
            onSelect={() => onChoose(option.kind)}
          />
        </View>
      ))}
      {fork === null ? null : (
        <View style={cell}>
          <Card
            mark={<ForkGlyph colour={colours.textStrong} />}
            title="Fork a turn"
            caption="From a checkpoint"
            testID="harness-fork"
            selected={fork.chosen}
            boxed={grid}
            onSelect={fork.onChoose}
          />
        </View>
      )}
    </View>
  );
};

const useStyles = themedStyles((colours) => ({
  // Up to three cards share one row and four go two to a row, as on the Desktop App.
  grid: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  cell: { flex: 1, minWidth: 0 },
  half: { flexBasis: "40%" },
  well: {
    borderRadius: 22,
    borderWidth: 1,
    borderColor: colours.hairline,
    backgroundColor: colours.panel,
    padding: 4,
    gap: 2,
  },
  card: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    minHeight: 56,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 16,
  },
  boxed: {
    borderWidth: 1,
    borderColor: colours.hairline,
    backgroundColor: colours.raised,
  },
  boxedOn: { borderColor: colours.textFaint },
  rowOn: { backgroundColor: colours.raised },
  pressed: { transform: [{ scale: 0.97 }] },
  text: { flex: 1, minWidth: 0, gap: 2 },
  title: { ...mobileType.heading, fontWeight: "500", color: colours.textDefault },
  titleOn: { color: colours.textStrong },
  caption: { ...mobileType.footnote, color: colours.textSubtle },
}));
