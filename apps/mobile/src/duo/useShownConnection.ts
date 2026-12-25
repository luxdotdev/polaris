import type { ConnectionState } from "@polaris/protocol";
import { ShownConnection } from "../home/feed/quiet.ts";
import { useShown } from "../home/feed/shownConnection.ts";
import type { HostConnection } from "../runtime/hostConnection.ts";

/** The Host's Connection State, a brief reconnect kept quiet; null connection reads connected. */
export const useShownConnection = (connection: HostConnection | null): ConnectionState => {
  const shown = useShown(connection);

  return ShownConnection.$is("Away")(shown) ? shown.connection : "connected";
};
