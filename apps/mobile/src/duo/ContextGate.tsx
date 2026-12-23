/** The Changes tab until a Turn is focused: why nothing shows yet, else the focused Turn's pane. */
import { mobileType } from "@polaris/ui/tokens";
import type { ReactNode } from "react";
import { Text, View } from "react-native";
import { themedStyles } from "../theme/index.ts";
import type { TurnContext } from "./context.ts";
import { ContextShown, type ContextShownInput, contextShownOf } from "./contextShown.ts";

const Notice = ({ words }: { readonly words: string }) => {
  const styles = useStyles();

  return (
    <View style={styles.pane}>
      <Text style={styles.words}>{words}</Text>
    </View>
  );
};

export const ContextGate = ({
  pane,
  ...input
}: ContextShownInput & { readonly pane: (context: TurnContext) => ReactNode }) =>
  ContextShown.$match(contextShownOf(input), {
    Connecting: () => <Notice words="Connecting…" />,
    Away: ({ line }) => <Notice words={line} />,
    Unfocused: () => <Notice words="Tap a tool call, file or finding to inspect it." />,
    Focused: ({ context }) => pane(context),
  });

const useStyles = themedStyles((colours) => ({
  pane: {
    flex: 1,
    backgroundColor: colours.panel,
    borderLeftWidth: 1,
    borderLeftColor: colours.hairline,
  },
  words: { ...mobileType.callout, color: colours.textSubtle, textAlign: "center", padding: 40 },
}));
