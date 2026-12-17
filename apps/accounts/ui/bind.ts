/**
 * Approving a Host's binding (ENG-1713; README, Binding step-up): the Desktop App opens
 * `/account#bindHost=<hash>`; this page names the Host and the requesting app, and a passkey
 * approves that one signed registration. DOM-free.
 */
import { Match, Option, Schema } from "effect";
import { approveBind, type Authenticator, BIND_GONE } from "./ceremony.ts";
import { Bind, BindDetails } from "./flows.ts";
import { type Fetch, send } from "./request.ts";

export { Bind, BindDetails } from "./flows.ts";

const decodeDetails = Schema.decodeUnknownOption(BindDetails);

const UNANSWERED = "This server didn't answer. Try again.";

const read = async (fetch: Fetch, bindHost: string): Promise<Bind> => {
  const response = await send(fetch, "POST", "/v1/account/passkeys/bind-details", { bindHost });

  if (response.status === 401) return Bind.SignedOut();

  if (response.status === 400) return Bind.Gone();

  const details = response.ok
    ? decodeDetails(await response.json().catch(() => null))
    : Option.none();

  return Option.match(details, {
    onNone: () => Bind.Failed({ reason: UNANSWERED }),
    onSome: (details) => Bind.Asking({ details, reason: null }),
  });
};

export interface BindShell {
  readonly fetch: Fetch;
  readonly authenticator: Authenticator;
  readonly changed: () => void;
}

export const createBind = (shell: BindShell, bindHost: string) => {
  let bind: Bind = Bind.Loading();

  const set = (next: Bind) => {
    bind = next;
    shell.changed();
  };

  const load = async () => {
    set(Bind.Loading());
    set(await read(shell.fetch, bindHost).catch(() => Bind.Failed({ reason: UNANSWERED })));
  };

  const approve = async () => {
    if (!Bind.$is("Asking")(bind)) return;
    const { details } = bind;

    set(Bind.Approving({ details }));
    const finished = await approveBind(shell.fetch, shell.authenticator, bindHost);

    set(
      Match.valueTags(finished, {
        Done: () => Bind.Approved({ details }),
        SignedOut: () => Bind.SignedOut(),
        NoPasskey: () => Bind.NoPasskey(),
        Locked: () => Bind.NoPasskey(),
        Failed: ({ reason }) =>
          reason === BIND_GONE ? Bind.Gone() : Bind.Asking({ details, reason }),
      })
    );
  };

  const decline = () => {
    if (Bind.$is("Asking")(bind)) set(Bind.Declined({ details: bind.details }));
  };

  return { view: () => bind, load, approve, decline };
};

export type BindFlow = ReturnType<typeof createBind>;
