/** Settings → Product telemetry, from Settings or the notice's What's sent. */
import { useNavigation } from "../navigation/navigation.ts";
import { ProductTelemetryScreen } from "../settings/index.ts";

const Telemetry = () => <ProductTelemetryScreen onBack={useNavigation().back} />;

export default Telemetry;
