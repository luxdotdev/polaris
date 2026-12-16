/**
 * Web App access over IPC (ENG-1704, ADR 0148): a Host's route as Settings shows it, and the
 * bind that runs in the main process, where the Account's session token stays: the Host signs a
 * registration, the Account Server takes it, and the Host gets the capability it polls with.
 */
import { WebAppAnnouncement, WebAppRecoveryCode } from "@polaris/protocol";
import { Schema } from "effect";
import type { Plain } from "./api.ts";

const OnHost = { hostKey: Schema.String.check(Schema.isMinLength(1)) };

export const WebAppAccessRequestInputs = {
  "webAppAccess.status": Schema.Struct(OnHost),
  "webAppAccess.approveRecovery": Schema.Struct({ ...OnHost, code: WebAppRecoveryCode }),
  /** Binds the Host to `accountId`'s person on its Account Server, then turns the route on. */
  "webAppAccess.enable": Schema.Struct({
    ...OnHost,
    accountId: Schema.String.check(Schema.isMinLength(1)),
  }),
  /** Off on the Host: every browser is cut at once and the Host leaves the Account's list. */
  "webAppAccess.disable": Schema.Struct(OnHost),
  /** Marks one announcement seen on every Client. */
  "webAppAccess.acknowledge": Schema.Struct({
    ...OnHost,
    id: WebAppAnnouncement.cases.BrowserAdmitted.fields.id,
  }),
} as const;

export type WebAppAccessMethod = keyof typeof WebAppAccessRequestInputs;

/** The Account a Host is bound to, as Settings names it. */
export interface WebAppAccountView {
  readonly issuer: string;
  readonly personId: string;
  readonly login: string;
  /** "Polaris Cloud", or the Account Server's host. */
  readonly serverLabel: string;
}

export interface WebAppAccessView {
  readonly state: "on" | "off";
  /** On, and the relay accepted the Host's key proof. */
  readonly connected: boolean;
  /** The bound Account; null while off. */
  readonly account: WebAppAccountView | null;
  /** The id of the Account signed in here that the route is bound to; null when none is. */
  readonly accountId: string | null;
}

export type WebAppAnnouncementView = Plain<WebAppAnnouncement>;

export type WebAppAccessRequestOutputs = {
  readonly "webAppAccess.status": WebAppAccessView;
  readonly "webAppAccess.approveRecovery": null;
  readonly "webAppAccess.enable": WebAppAccessView;
  readonly "webAppAccess.disable": WebAppAccessView;
  readonly "webAppAccess.acknowledge": null;
};

/** The IPC code of an enable the Account Server refused for want of a passkey on the Account. */
export const PASSKEY_REQUIRED = "PasskeyRequired";
