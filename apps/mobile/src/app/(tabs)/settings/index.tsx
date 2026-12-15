import { HorizonScreen } from "../../../horizon/index.tsx";
import { useNavigation } from "../../../navigation/navigation.ts";
import { SettingsScreen } from "../../../settings/index.ts";

const Settings = () => {
  const navigation = useNavigation();

  return (
    <HorizonScreen>
      <SettingsScreen
        onHosts={navigation.openHosts}
        onTelemetry={() => navigation.push({ screen: "telemetry" })}
      />
    </HorizonScreen>
  );
};

export default Settings;
