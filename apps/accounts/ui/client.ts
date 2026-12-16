/**
 * Account Settings in the browser: the controller's state painted into `#app`, its clicks
 * routed back, and the browser's own passkey sheet as the authenticator.
 */
import { Match } from "effect";
import { deviceNameOf } from "./actions.ts";
import type { Authenticator } from "./ceremony.ts";
import { createController, type Focus } from "./controller.ts";
import { renderScreen } from "./render.ts";
import { pageOf, type Page } from "./route.ts";
import type { CredentialParts } from "./webauthn.ts";

const app = document.getElementById("app");

const page: Page | undefined = pageOf(new URL(location.href));

const server = app?.dataset["server"] ?? "Polaris Cloud";

/** The parts of a public-key credential this page sends, or null for anything else. */
const partsOf = (credential: Credential | null): CredentialParts | null => {
  if (!(credential instanceof PublicKeyCredential)) return null;
  const { response } = credential;

  if (
    !(response instanceof AuthenticatorAttestationResponse) &&
    !(response instanceof AuthenticatorAssertionResponse)
  )
    return null;

  return {
    id: credential.id,
    type: credential.type,
    rawId: credential.rawId,
    authenticatorAttachment: credential.authenticatorAttachment,
    getClientExtensionResults: () => credential.getClientExtensionResults(),
    response,
  };
};

const authenticator: Authenticator = {
  create: async (options) => partsOf(await navigator.credentials.create(options)),
  get: async (options) => partsOf(await navigator.credentials.get(options)),
};

let paint: (focus?: Focus) => void = () => undefined;

const controller =
  page === undefined
    ? undefined
    : createController({
        fetch: (input, init) => fetch(input, init),
        authenticator,
        page,
        deviceName: deviceNameOf(navigator.userAgent),
        navigate: (path) => location.assign(path),
        changed: (focus) => paint(focus),
      });

/** Repaints, keeping focus on the control with the same act and key when it survives. */
paint = (focus) => {
  if (app === null || page === undefined || controller === undefined) return;
  const active = document.activeElement;

  const kept =
    focus ??
    (active instanceof HTMLElement && active.dataset["act"] !== undefined
      ? { act: active.dataset["act"], key: active.dataset["key"] ?? "" }
      : undefined);

  const { state, ceremony } = controller.view();

  app.innerHTML = renderScreen({ page, server, clock: { now: new Date() }, state, ceremony }).text;

  if (kept === undefined) return;

  app
    .querySelector<HTMLElement>(
      `[data-act="${CSS.escape(kept.act)}"][data-key="${CSS.escape(kept.key)}"]`
    )
    ?.focus();
};

const onClick = (event: MouseEvent) => {
  const button =
    event.target instanceof Element ? event.target.closest<HTMLElement>("[data-act]") : null;

  if (button === null || controller === undefined) return;
  const key = button.dataset["key"] ?? "";

  Match.value(button.dataset["act"]).pipe(
    Match.when("ask", () => controller.ask(key)),
    Match.when("cancel", () => controller.cancel(key)),
    Match.when("run", () => void controller.run(key)),
    Match.when("ceremony", () => void controller.runCeremony()),
    Match.orElse(() => undefined)
  );
};

app?.addEventListener("click", onClick);

void controller?.start();
