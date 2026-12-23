import { Stack } from "expo-router";
import { TabGround } from "../../../horizon/tab.tsx";
import { LARGE_TITLE } from "../../../navigation/presentation.ts";
import { TabStack } from "../../../navigation/TabStack.tsx";

/** Hosts opened from another tab still has Settings beneath it to go back to. */
export const unstable_settings = { anchor: "index" };

// Hosts is on this tab's stack, so the tab bar stays (MX-AD, ENG-567).
const SettingsLayout = () => (
  <TabGround>
    <TabStack title="Settings">
      <Stack.Screen name="hosts" options={{ ...LARGE_TITLE, title: "Hosts" }} />
    </TabStack>
  </TabGround>
);

export default SettingsLayout;
