/**
 * The Harness choice under the composer (Paper MR-4a/4b; the Desktop App's `HarnessChoiceRow`):
 * a card per Harness, up to three, side by side in a wide column and compact rows in a narrow one.
 */
import type { HarnessKind, Model } from "@polaris/protocol";
import { mobileType } from "@polaris/ui/tokens";
import { Pressable, Text, View } from "react-native";
import Svg, { Path } from "react-native-svg";
import { Celestial, sessionCelestial } from "../celestial";
import { themedStyles, useTheme } from "../theme/index.ts";
import { CONTENT_TEXT_SCALE } from "../theme/textScale.ts";
import { cardCaption } from "./cards.ts";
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

const Card = ({
  option,
  caption,
  selected,
  boxed,
  onSelect,
}: {
  readonly option: HarnessOption;
  readonly caption: string;
  readonly selected: boolean;
  /** Its own bordered card (the grid); otherwise a row in one well. */
  readonly boxed: boolean;
  readonly onSelect: () => void;
}) => {
  const styles = useStyles();
  const { colours } = useTheme();

  return (
    <Pressable
      onPress={onSelect}
      accessibilityRole="radio"
      accessibilityState={{ checked: selected }}
      accessibilityLabel={`${option.name}, ${caption}`}
      testID={`harness-${option.kind}`}
      style={({ pressed }) => [
        styles.card,
        boxed ? styles.boxed : null,
        boxed && selected ? styles.boxedOn : null,
        !boxed && selected ? styles.rowOn : null,
        pressed ? styles.pressed : null,
      ]}
    >
      <View style={option.startable ? null : styles.muted}>
        <Celestial body={sessionCelestial(null)} harness={option.kind} size={24} />
      </View>
      <View style={styles.text}>
        <Text
          style={[styles.title, selected ? styles.titleOn : null]}
          numberOfLines={1}
          maxFontSizeMultiplier={CONTENT_TEXT_SCALE}
        >
          {option.name}
        </Text>
        <Text style={styles.caption} numberOfLines={1} maxFontSizeMultiplier={CONTENT_TEXT_SCALE}>
          {caption}
        </Text>
      </View>
      {selected ? <Check colour={colours.textStrong} /> : null}
    </Pressable>
  );
};

export interface HarnessCardsProps {
  readonly options: ReadonlyArray<HarnessOption>;
  readonly chosen: HarnessKind | null;
  readonly columns: 1 | 2;
  /** Each card's Models, as far as they are known. */
  readonly models: (kind: HarnessKind) => ReadonlyArray<Model>;
  /** The Model a tap on the card selects and Send dispatches; null for the default. */
  readonly modelFor: (kind: HarnessKind) => Model | null;
  /** Its last-used Model is still being listed: the caption says so instead of a name. */
  readonly pendingFor: (kind: HarnessKind) => boolean;
  readonly onChoose: (kind: HarnessKind) => void;
}

export const HarnessCards = ({
  options,
  chosen,
  columns,
  models,
  modelFor,
  pendingFor,
  onChoose,
}: HarnessCardsProps) => {
  const styles = useStyles();
  const grid = columns === 2;

  return (
    <View accessibilityRole="radiogroup" style={grid ? styles.grid : styles.well}>
      {options.map((option) => (
        <View key={option.kind} style={grid ? styles.cell : null}>
          <Card
            option={option}
            caption={cardCaption(
              option,
              models(option.kind),
              modelFor(option.kind),
              pendingFor(option.kind)
            )}
            selected={option.kind === chosen}
            boxed={grid}
            onSelect={() => onChoose(option.kind)}
          />
        </View>
      ))}
    </View>
  );
};

const useStyles = themedStyles((colours) => ({
  // Up to three cards share one row, as on the Desktop App.
  grid: { flexDirection: "row", gap: 10 },
  cell: { flex: 1, minWidth: 0 },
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
  pressed: { opacity: 0.7 },
  muted: { opacity: 0.45 },
  text: { flex: 1, minWidth: 0, gap: 2 },
  title: { ...mobileType.heading, fontWeight: "500", color: colours.textDefault },
  titleOn: { color: colours.textStrong },
  caption: { ...mobileType.footnote, color: colours.textSubtle },
}));
