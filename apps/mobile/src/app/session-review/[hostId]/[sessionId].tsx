/** Review (M5) of a Turn; without a `turnId` it reviews the latest one that ended. */
import { Redirect, useLocalSearchParams } from "expo-router";
import { routeOfFocus, TAB_HREFS } from "../../../navigation/href.ts";
import { useNavigation } from "../../../navigation/navigation.ts";
import { ReviewScreen } from "../../../review/index.ts";

const SessionReview = () => {
  const route = routeOfFocus(["session-review"], useLocalSearchParams());
  const navigation = useNavigation();

  if (route.screen !== "review") return <Redirect href={TAB_HREFS.sessions} />;

  return (
    <ReviewScreen
      hostId={route.hostId}
      sessionId={route.sessionId}
      turnId={route.turnId}
      onBack={navigation.back}
    />
  );
};

export default SessionReview;
