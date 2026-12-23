/** A new agent session (MX-AO); once it starts, its thread takes the screen's place. */
import { useLocalSearchParams } from "expo-router";
import { Alert } from "react-native";
import { routeOfFocus } from "../navigation/href.ts";
import { useScreenMoves } from "../navigation/navigation.ts";
import { NewSessionScreen, unsentNotice, useSheetData } from "../newSession/index.ts";
import { useHosts } from "../runtime/hosts.tsx";

const NewSession = () => {
  const route = routeOfFocus(["new-session"], useLocalSearchParams());
  const screen = useScreenMoves();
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
      onStarted={(startedOn, sessionId) =>
        screen.replace({ screen: "thread", hostId: startedOn, sessionId, rise: true })
      }
      onUnsent={(unsent) => Alert.alert("Couldn't send the prompt", unsentNotice(unsent))}
      onBack={screen.back}
    />
  );
};

export default NewSession;
