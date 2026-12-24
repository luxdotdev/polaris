/** Which answers an Extension may give an approval (packages/protocol/computer-use.md). */
import { Actor, type AlwaysFacts, PairingId, plainAlwaysAllowed } from "@polaris/protocol";

const EXTENSION = Actor.cases.Extension.make({ pairingId: PairingId.make("sdk"), name: "sdk" });

/**
 * Whether an Extension may answer with `{ kind: "allow", remember: true }`. Never for a question,
 * a secret, computer use or a Grant (the user's alone), nor for what is allowed once or by its
 * own card's scope: a Data Source, a Data write, an origin or an inspector attach.
 */
export const alwaysAllowable = (request: AlwaysFacts): boolean =>
  request.kind !== "grant" && plainAlwaysAllowed(request, EXTENSION);
