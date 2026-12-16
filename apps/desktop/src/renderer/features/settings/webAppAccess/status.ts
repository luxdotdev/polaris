/** Latest status per Host in one view. Browser rows and the Host switch never share a visit. */
import { createLatest } from "@polaris/view-state";
import type { Result } from "../../../../shared/api.ts";
import type { WebAppAccessView } from "../../../../shared/webAppAccessContract.ts";
import { polaris } from "../../bridge.ts";

type Status = Result<WebAppAccessView>;

export const createStatusReads = (
  ask: (hostKey: string) => Promise<Status> = (hostKey) =>
    polaris().request("webAppAccess.status", { hostKey })
) => {
  const latest = createLatest<string>();

  const read = (hostKey: string, receive: (result: Status) => void) => {
    const ticket = latest.begin(hostKey);

    const deliver = (result: Status) => {
      if (latest.isCurrent(ticket)) receive(result);
    };

    void ask(hostKey).then(deliver, (cause: unknown) =>
      deliver({ ok: false, error: { code: "Failed", message: String(cause) } })
    );
  };

  return { read, leave: latest.cancel, clear: latest.clear };
};
