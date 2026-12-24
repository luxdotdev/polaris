import { useLocalSearchParams } from "expo-router";
import { DevicesScreen } from "../devices/DevicesScreen.tsx";
import { routeOfFocus } from "../navigation/href.ts";

const Devices = () => {
  const route = routeOfFocus(["devices"], useLocalSearchParams());

  return <DevicesScreen first={route.screen === "devices" ? route.hostId : undefined} />;
};

export default Devices;
