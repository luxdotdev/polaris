/** Sessions: Home under its large title, with the system's search and New agent session. */
import { Stack } from "expo-router";
import { useState } from "react";
import { useHomeHosts } from "../../../home/feed/useHomeHosts.ts";
import { HomeScreen } from "../../../home/HomeScreen.tsx";
import { useNavigation } from "../../../navigation/navigation.ts";

const Sessions = () => {
  const navigation = useNavigation();
  const [search, setSearch] = useState("");
  // No Host to start one on (MX-AV's "No hosts yet"): the button dims and does nothing.
  const noHosts = useHomeHosts().length === 0;

  return (
    <>
      <Stack.SearchBar
        placeholder="Search agent sessions"
        hideWhenScrolling={false}
        onChangeText={(event) => setSearch(event.nativeEvent.text)}
        onCancelButtonPress={() => setSearch("")}
      />
      <Stack.Toolbar placement="right">
        <Stack.Toolbar.Button
          icon="square.and.pencil"
          accessibilityLabel="New agent session"
          disabled={noHosts}
          onPress={() => navigation.openNewSession()}
        />
      </Stack.Toolbar>
      <HomeScreen
        search={search}
        actions={{
          openSession: (hostId, sessionId) =>
            navigation.push({ screen: "thread", hostId, sessionId }),
          openConstellation: (hostId, constellationId) =>
            navigation.push({ screen: "constellation", hostId, constellationId }),
          openHosts: navigation.openHosts,
          link: () => navigation.push({ screen: "link" }),
        }}
      />
    </>
  );
};

export default Sessions;
