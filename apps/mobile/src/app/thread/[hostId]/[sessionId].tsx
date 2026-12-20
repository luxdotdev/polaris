/** The thread; on an unfolded or half-folded Duo it also takes the Duo's focus and composer. */
import { SessionId } from "@polaris/protocol";
import { Redirect, useLocalSearchParams } from "expo-router";
import { useDuoThread } from "../../../duo/duoThread.ts";
import { routeOfFocus, TAB_HREFS } from "../../../navigation/href.ts";
import { useNavigation } from "../../../navigation/navigation.ts";
import { ThreadScreen } from "../../../thread/index.ts";

const Thread = () => {
  const route = routeOfFocus(["thread"], useLocalSearchParams());
  const navigation = useNavigation();
  const duo = useDuoThread();

  if (route.screen !== "thread") return <Redirect href={TAB_HREFS.sessions} />;

  return (
    <ThreadScreen
      hostId={route.hostId}
      sessionId={SessionId.make(route.sessionId)}
      onBack={navigation.back}
      rise={route.rise === true}
      {...duo}
    />
  );
};

export default Thread;
