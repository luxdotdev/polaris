import { useNavigation } from "../../../navigation/navigation.ts";
import { SettingsScreen } from "../../../settings/index.ts";

const Settings = () => {
  const navigation = useNavigation();

  return (
    <SettingsScreen
      onHosts={navigation.openHosts}
      onTelemetry={() => navigation.push({ screen: "telemetry" })}
    />
  );
};

export default Settings;
