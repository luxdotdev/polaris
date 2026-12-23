import type { LinkedDeviceId } from "@polaris/protocol";
import { createActionStore } from "@polaris/view-state";
import { Effect, Option } from "effect";
import type { HostConnection } from "../runtime/hostConnection.ts";

export const unlinkKey = (hostId: string, deviceId: LinkedDeviceId) =>
  JSON.stringify([hostId, deviceId]);

export const browserUnlinks = createActionStore<void, string>({ defect: () => "failed" });

/** The same action from Devices and a notification, even if the screen closes while waiting. */
export const requestUnlink = async (
  hostId: string,
  id: LinkedDeviceId,
  send: () => Promise<void>
) => {
  const outcome = await browserUnlinks.run(unlinkKey(hostId, id), async () => {
    await send();

    return { ok: true, value: undefined };
  });

  if (Option.isSome(outcome) && !outcome.value.ok) throw new Error("Could not unlink browser");
};

export const unlinkBrowser = async (
  host: Pick<HostConnection, "hostId" | "run" | "teammate" | "route">,
  id: LinkedDeviceId
) => {
  if (host.teammate !== null || host.route !== "relay") throw new Error("Not a linked host");

  await requestUnlink(host.hostId, id, () =>
    host.run((client) =>
      client["devices.unlink"]({ id }).pipe(Effect.timeout("5 seconds"), Effect.asVoid)
    )
  );
};
