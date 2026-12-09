import { expect, test } from "bun:test";
import { InstallationId, InstallationIdentityPublic } from "../identity/wire.ts";
import { postRegistration } from "./http.ts";

const identity = InstallationIdentityPublic.make({
  installationId: InstallationId.make("0".repeat(32)),
  publicKeys: { ed25519: "A".repeat(43), mlDsa44: "A".repeat(1750) },
  pow: { nonce: 0, difficultyBits: 17 },
});

test.each(["17", "26.5", "27", "unavailable"])(
  "does not solve a missing increase or out-of-range registration target (%s)",
  async (bits) => {
    let posts = 0;

    const result = await postRegistration(
      async () => {
        posts++;

        return new Response(null, { status: 428, headers: { "Telemetry-PoW-Bits": bits } });
      },
      "https://telemetry.test/api",
      identity,
      new AbortController().signal,
      Date.now
    );

    expect(result.outcome).toBe("retry");
    expect(posts).toBe(1);
  }
);
