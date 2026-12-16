import { Stack } from "expo-router";
import { TabGround } from "../../../horizon/tab.tsx";
import { TabStack } from "../../../navigation/TabStack.tsx";

/** Hosts opened from another tab still has Settings beneath it to go back to. */
export const unstable_settings = { anchor: "index" };

// Hosts keeps its own back row for now, and the tab bar with it (MX-AD, ENG-567).
const SettingsLayout = () => (
  <TabGround>
    <TabStack title="Settings">
      <Stack.Screen name="hosts" options={{ headerShown: false }} />
    </TabStack>
  </TabGround>
);

export default SettingsLayout;
