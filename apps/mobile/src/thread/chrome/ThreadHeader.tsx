/**
 * The session's floating chrome as the thread fills it (ENG-1660): the Celestial the rise lands in,
 * the state line or a constellation's progress, and the rare marks (a Critical count, the Aside,
 * who is watching, Needs you). Review and Share move into More, as on the Desktop App's menu.
 */
import type { CelestialBody, HarnessKind } from "@polaris/protocol";
import { mobileType } from "@polaris/ui/tokens";
import { type ComponentRef, type ReactNode, useRef } from "react";
import { ActionSheetIOS, Text, View } from "react-native";
import { Celestial } from "../../celestial";
import { InboxBadge } from "../../inbox/index.ts";
import { themedStyles } from "../../theme/index.ts";
import { CHROME_TEXT_SCALE } from "../../theme/textScale.ts";
import { SLOT_SIZE } from "../Rise.tsx";
import { Diamond } from "../Row.tsx";
import type { HeaderLine } from "../rows.ts";
import type { MoreItem } from "./more.ts";
import { ThreadChrome } from "./ThreadChrome.tsx";

/** The session's look in the header: its celestial, working while a Turn runs. */
export interface HeaderBody {
  readonly body: CelestialBody;
  readonly harness: HarnessKind;
  readonly working: boolean;
}

export type { MoreItem } from "./more.ts";

/** More's items in an action sheet. */
const openMore = (items: ReadonlyArray<MoreItem>) => {
  ActionSheetIOS.showActionSheetWithOptions(
    { options: [...items.map((item) => item.label), "Cancel"], cancelButtonIndex: items.length },
    (index) => items[index]?.onPress()
  );
};

/** "Working · turn 24 · polaris", the state set apart. */
export const StateLine = ({ line }: { readonly line: HeaderLine }) => {
  const styles = useStyles();

  return (
    <Text style={styles.subtitle} numberOfLines={1} maxFontSizeMultiplier={CHROME_TEXT_SCALE}>
      <Text style={styles.subtitleState}>{line.state}</Text>
      {line.rest === "" ? "" : ` · ${line.rest}`}
    </Text>
  );
};

export type SlotNode = ComponentRef<typeof View>;

/** The Celestial's slot, handed over once laid out for the rise to land in. */
const Slot = ({
  celestial,
  rising,
  away,
  onSlot,
}: {
  readonly celestial: HeaderBody;
  readonly rising: boolean;
  readonly away: boolean;
  readonly onSlot: ((node: SlotNode) => void) | undefined;
}) => {
  const styles = useStyles();
  const ref = useRef<SlotNode>(null);

  const measure = () => {
    if (ref.current !== null) onSlot?.(ref.current);
  };

  return (
    <View
      ref={ref}
      style={rising ? styles.slotEmpty : away ? styles.slotAway : null}
      onLayout={measure}
    >
      <Celestial
        body={celestial.body}
        harness={celestial.harness}
        size={SLOT_SIZE}
        working={celestial.working}
      />
    </View>
  );
};

export interface ThreadHeaderProps {
  readonly arrangement: "buttons" | "pill";
  readonly shown: boolean;
  readonly title: string;
  readonly subtitle: ReactNode;
  readonly celestial: HeaderBody | null;
  readonly criticals: number;
  readonly onBack: () => void;
  readonly onCompose?: (() => void) | undefined;
  /** More's items; null leaves More out (`moreMenu`). */
  readonly more: ReadonlyArray<MoreItem> | null;
  /** The celestial is still on its way up (MX-AS): its slot stays empty. */
  readonly rising?: boolean;
  /** The Host is reconnecting (MX-AV): the celestial dims and stills. */
  readonly away?: boolean;
  /** The Celestial's slot once laid out: where the rise lands. */
  readonly onSlot?: (node: SlotNode) => void;
  readonly sharing?: ReactNode;
  readonly aside?: ReactNode;
  readonly onHeight?: (height: number) => void;
}

export const ThreadHeader = ({
  arrangement,
  shown,
  title,
  subtitle,
  celestial,
  criticals,
  onBack,
  onCompose,
  more,
  rising = false,
  away = false,
  onSlot,
  sharing,
  aside,
  onHeight,
}: ThreadHeaderProps) => {
  const styles = useStyles();

  return (
    <ThreadChrome
      arrangement={arrangement}
      shown={shown}
      title={title}
      leading={
        celestial === null ? null : (
          <Slot celestial={celestial} rising={rising} away={away} onSlot={onSlot} />
        )
      }
      subtitle={subtitle}
      onBack={onBack}
      onCompose={onCompose}
      onMore={more === null ? undefined : () => openMore(more)}
      onHeight={onHeight}
      extras={
        <>
          {criticals === 0 ? null : (
            <View style={styles.pill}>
              <Diamond />
              <Text style={styles.pillLabel} maxFontSizeMultiplier={CHROME_TEXT_SCALE}>
                {criticals} critical
              </Text>
            </View>
          )}
          {aside}
          {sharing}
          <InboxBadge />
        </>
      }
    />
  );
};

const useStyles = themedStyles((colours) => ({
  subtitle: { ...mobileType.index, color: colours.textSubtle, flexShrink: 1 },
  subtitleState: { fontWeight: "500", color: colours.textDefault },
  slotEmpty: { opacity: 0 },
  slotAway: { opacity: 0.35 },
  pill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    height: 30,
    paddingHorizontal: 10,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: colours.hairline,
    backgroundColor: colours.panel,
  },
  pillLabel: { ...mobileType.footnote, fontWeight: "500", color: colours.textDefault },
}));
