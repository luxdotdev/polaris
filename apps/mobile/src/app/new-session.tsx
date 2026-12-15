/** A new agent session (MX-AO); once it starts, its thread takes the screen's place. */
import { useLocalSearchParams } from "expo-router";
import { routeOfFocus } from "../navigation/href.ts";
import { useNavigation, useWhileFocused } from "../navigation/navigation.ts";
import { NewSessionScreen, useSheetData } from "../newSession/index.ts";
import { useHosts } from "../runtime/hosts.tsx";

const NewSession = () => {
  const route = routeOfFocus(["new-session"], useLocalSearchParams());
  const navigation = useNavigation();
  const whileFocused = useWhileFocused();
  const { hosts, api } = useSheetData();
  const connections = useHosts();
  const workspaceId = route.screen === "newSession" ? route.workspaceId : null;
  const hostId = route.screen === "newSession" ? route.hostId : undefined;

  return (
    <NewSessionScreen
      hosts={hosts}
      api={api}
      {...(workspaceId === null ? {} : { workspaceId })}
      {...(hostId === undefined ? {} : { hostId })}
      connectionFor={(id) => connections.find((c) => c.hostId === id) ?? null}
      // Started after this screen was left (Back before the Host answered): nothing is replaced.
      onStarted={whileFocused((startedOn: string, sessionId: string) =>
        navigation.replace({ screen: "thread", hostId: startedOn, sessionId, rise: true })
      )}
      onBack={navigation.back}
    />
  );
};

export default NewSession;
