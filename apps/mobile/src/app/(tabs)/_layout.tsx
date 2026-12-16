/** The system tab bar (ADR 0145): Sessions, Review with its count, and Settings. */
import { NativeTabs } from "expo-router/native-tabs";
import { TabFootProvider } from "../../home/ui/tabFoot.tsx";
import { useReadyToReview } from "../../review/index.ts";
import { useTheme } from "../../theme/index.ts";

const TabsLayout = () => {
  const { colours } = useTheme();
  const ready = useReadyToReview().rows.length;

  return (
    <TabFootProvider>
      <NativeTabs tintColor={colours.textStrong}>
        <NativeTabs.Trigger name="(sessions)">
          <NativeTabs.Trigger.Label>Sessions</NativeTabs.Trigger.Label>
          <NativeTabs.Trigger.Icon sf="list.bullet" />
        </NativeTabs.Trigger>
        <NativeTabs.Trigger name="review">
          <NativeTabs.Trigger.Label>Review</NativeTabs.Trigger.Label>
          <NativeTabs.Trigger.Icon sf={{ default: "bubble.left", selected: "bubble.left.fill" }} />
          {ready > 0 ? <NativeTabs.Trigger.Badge>{String(ready)}</NativeTabs.Trigger.Badge> : null}
        </NativeTabs.Trigger>
        <NativeTabs.Trigger name="settings">
          <NativeTabs.Trigger.Label>Settings</NativeTabs.Trigger.Label>
          <NativeTabs.Trigger.Icon sf={{ default: "gearshape", selected: "gearshape.fill" }} />
        </NativeTabs.Trigger>
      </NativeTabs>
    </TabFootProvider>
  );
};

export default TabsLayout;
