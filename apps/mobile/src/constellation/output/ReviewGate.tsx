/** The Output's Review tab: why no review shows yet, a button that starts one, or the review. */
import { mobileType } from "@polaris/ui/tokens";
import type { ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import { themedStyles } from "../../theme/index.ts";
import { ReviewShown, type ReviewShownInput, reviewShownOf } from "./reviewShown.ts";

const Notice = ({ words }: { readonly words: string }) => {
  const styles = useStyles();

  return <Text style={styles.words}>{words}</Text>;
};

const Start = ({ onStart }: { readonly onStart: () => void }) => {
  const styles = useStyles();

  return (
    <View style={styles.start}>
      <Text style={styles.note}>The latest turn's changes, its risk summary and findings.</Text>
      <Pressable accessibilityRole="button" onPress={onStart} style={styles.button}>
        <Text style={styles.buttonText}>Review turn</Text>
      </Pressable>
    </View>
  );
};

export interface ReviewGateProps extends ReviewShownInput {
  readonly onStart: (turnId: string) => void;
  readonly review: (shown: ReturnType<typeof ReviewShown.Review>) => ReactNode;
}

export const ReviewGate = ({ onStart, review, ...input }: ReviewGateProps) =>
  ReviewShown.$match(reviewShownOf(input), {
    Connecting: () => <Notice words="Connecting…" />,
    Away: ({ line }) => <Notice words={line} />,
    NoTurn: () => <Notice words="A turn's review shows here once it ends." />,
    Unreviewed: ({ turnId }) => <Start onStart={() => onStart(turnId)} />,
    Review: (shown) => review(shown),
  });

const useStyles = themedStyles((c) => ({
  words: { ...mobileType.callout, color: c.textSubtle, textAlign: "center", padding: 40 },
  start: { padding: 16, gap: 12, alignItems: "flex-start" },
  note: { ...mobileType.footnote, color: c.textSubtle },
  button: {
    minHeight: 44,
    paddingHorizontal: 18,
    borderRadius: 22,
    justifyContent: "center",
    backgroundColor: c.raised,
  },
  buttonText: { ...mobileType.label, color: c.textDefault },
}));
