import { HostsScreen } from "../../../hosts/HostsScreen.tsx";
import { useNavigation } from "../../../navigation/navigation.ts";

const Hosts = () => <HostsScreen onBack={useNavigation().back} />;

export default Hosts;
