/** What an approval's text leaves out of what runs, under it (V-547); nothing when it is whole. */
import { mobileType } from "@polaris/ui/tokens";
import { Text } from "react-native";
import { useTheme } from "../../theme/index.ts";
import { CONTENT_TEXT_SCALE } from "../../theme/textScale.ts";

export const HiddenNote = ({ note }: { readonly note: string | null }) => {
  const { colours } = useTheme();

  return note === null ? null : (
    <Text
      maxFontSizeMultiplier={CONTENT_TEXT_SCALE}
      style={{ ...mobileType.footnote, color: colours.needsYouText }}
    >
      {note}
    </Text>
  );
};
