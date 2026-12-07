import { createHash } from "node:crypto";
import { Schema } from "effect";

export const Identity = Schema.Struct({
  accountEmail: Schema.optionalKey(Schema.NullOr(Schema.String)),
  accountOrganization: Schema.optionalKey(Schema.NullOr(Schema.String)),
});

type Identity = typeof Identity.Type;

const normalize = (value: string | null | undefined) =>
  value?.normalize("NFKC").trim().toLowerCase() || null;

export const accountIdentity = (provider: string, inner: Identity | null, outer: Identity) => {
  const email = normalize(inner?.accountEmail) ?? normalize(outer.accountEmail);
  const org = normalize(inner?.accountOrganization) ?? normalize(outer.accountOrganization);
  const aliases = [email, org, normalize(outer.accountEmail), normalize(outer.accountOrganization)];

  const account =
    email === null && org === null
      ? null
      : createHash("sha256")
          .update("polaris:plan-limit-account:v1\0")
          .update(JSON.stringify([provider, email, org]))
          .digest("hex");

  return {
    account,
    // Some CLIs repeat the identity in display fields, where it must not escape either.
    label: (value: string) => {
      const clean = normalize(value);

      if (clean === null || value.length > 120 || /[@\p{C}]/u.test(value)) return null;

      if (aliases.some((alias) => alias !== null && clean.includes(alias))) return null;

      return value.trim();
    },
  };
};
