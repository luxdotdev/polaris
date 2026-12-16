import { Redirect, useLocalSearchParams } from "expo-router";
import { ConstellationScreen } from "../../../constellation/index.ts";
import { routeOfFocus, TAB_HREFS } from "../../../navigation/href.ts";
import { useNavigation } from "../../../navigation/navigation.ts";

const Constellation = () => {
  const route = routeOfFocus(["constellation"], useLocalSearchParams());
  const navigation = useNavigation();

  if (route.screen !== "constellation") return <Redirect href={TAB_HREFS.sessions} />;

  return (
    <ConstellationScreen
      hostId={route.hostId}
      constellationId={route.constellationId}
      onBack={navigation.back}
    />
  );
};

export default Constellation;
