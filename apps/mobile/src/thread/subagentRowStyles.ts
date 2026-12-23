/** The Subagent row's styles: its labels on the well's panel keep 4.5:1 in both themes. */
import { mobileType } from "@polaris/ui/tokens";
import type { MobileColours } from "../theme/index.ts";

export const subagentRowStyles = (colours: MobileColours) =>
  ({
    well: {
      backgroundColor: colours.panel,
      borderColor: colours.hairline,
      borderWidth: 1,
      borderRadius: 14,
      paddingHorizontal: 12,
      paddingVertical: 8,
      marginBottom: 8,
      gap: 2,
    },
    head: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: 26 },
    moon: { width: 16, alignItems: "center" },
    name: { ...mobileType.subhead, fontWeight: "500", color: colours.textStrong, maxWidth: "45%" },
    title: { ...mobileType.footnote, color: colours.textSubtle, flex: 1 },
    state: { ...mobileType.index, color: colours.textSubtle },
    failed: { color: colours.failedText },
    place: { ...mobileType.index, color: colours.textSubtle, paddingLeft: 24 },
    actions: { flexDirection: "row", gap: 20, paddingLeft: 24 },
    live: { color: colours.textStrong },
    report: {
      borderTopWidth: 1,
      borderTopColor: colours.hairline,
      marginTop: 6,
      paddingTop: 8,
      paddingLeft: 24,
    },
    preview: { ...mobileType.footnote, color: colours.textDefault },
    toggle: { alignSelf: "flex-start", justifyContent: "center", minHeight: 32, marginTop: 2 },
    toggleText: { ...mobileType.footnote, fontWeight: "500", color: colours.textSubtle },
  }) as const;
