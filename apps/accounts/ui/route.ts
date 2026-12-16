/** Which Account Settings page a URL names, shared by the server and the client. */
import { Data } from "effect";
import { SETTINGS_PAGES, type SettingsPage } from "./view/settings.ts";

export type Page = Data.TaggedEnum<{
  Settings: { readonly page: SettingsPage };
  Create: Record<never, never>;
  /**
   * `/account/passkey/new`: `resume` is a pending Web App sign-in's continuation, `another` that
   * Account Settings sent the person to add a second passkey.
   */
  AddPasskey: { readonly resume: string | null; readonly another: boolean };
  /** `/account?continue=…`: the passkey step a Web App sign-in asks for. */
  StepUp: { readonly resume: string };
}>;

export const Page = Data.taggedEnum<Page>();

const isSettingsPage = (name: string): name is SettingsPage =>
  // SAFETY: widening to read-only strings only, for `includes`.
  (SETTINGS_PAGES as ReadonlyArray<string>).includes(name);

/** The page at `url`, or undefined for a path Account Settings doesn't serve. */
export const pageOf = (url: URL): Page | undefined => {
  const path = url.pathname.replace(/\/$/, "");

  if (path === "/account") {
    const resume = url.searchParams.get("continue");

    return resume === null || resume === ""
      ? Page.Settings({ page: "profile" })
      : Page.StepUp({ resume });
  }

  if (path === "/account/create") return Page.Create();

  if (path === "/account/passkey/new") {
    const resume = url.searchParams.get("continue");

    return Page.AddPasskey({
      resume: resume === "" ? null : resume,
      another: url.searchParams.has("another"),
    });
  }

  const name = path.slice("/account/".length);

  return path.startsWith("/account/") && isSettingsPage(name)
    ? Page.Settings({ page: name })
    : undefined;
};

/** The passkey step of a pending Web App sign-in. */
export const stepUpPath = (resume: string) => `/account?continue=${encodeURIComponent(resume)}`;

/** Adding a first passkey, carrying a pending sign-in's continuation through enrollment. */
export const addPasskeyPath = (resume: string | null) =>
  resume === null
    ? "/account/passkey/new"
    : `/account/passkey/new?continue=${encodeURIComponent(resume)}`;

/** How the page names its Account Server: "Polaris Cloud", else the issuer's host. */
export const serverLabelOf = (origin: string) =>
  origin === "https://auth.polaris.lux.dev" ? "Polaris Cloud" : new URL(origin).host;
