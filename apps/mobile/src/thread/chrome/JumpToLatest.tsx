/** MR-1b: back to the newest Turn while the chrome is away, on the chrome's glass (ENG-1660). */
import { Pressable } from "react-native";
import { themedStyles } from "../../theme/index.ts";
import { ChromeIcon, Surface } from "./Glass.tsx";
import { useChromeSurface } from "./useChromeSurface.ts";

export const JumpToLatest = ({ onPress }: { readonly onPress: () => void }) => {
  const styles = useStyles();

  return (
    <Surface surface={useChromeSurface()} style={styles.jump}>
      <Pressable
        style={styles.press}
        onPress={onPress}
        hitSlop={8}
        accessibilityRole="button"
        accessibilityLabel="Jump to latest"
      >
        <ChromeIcon name="latest" />
      </Pressable>
    </Surface>
  );
};

const useStyles = themedStyles(() => ({
  jump: {
    position: "absolute",
    bottom: 12,
    alignSelf: "center",
    width: 44,
    height: 44,
    borderRadius: 22,
  },
  press: { flex: 1, alignItems: "center", justifyContent: "center" },
}));
