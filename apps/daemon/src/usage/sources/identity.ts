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
          .update("polaris.plan-account.v2\0")
          .update(JSON.stringify([provider, email, org]))
          .digest("hex");

  return {
    account,
    // Only public vocabulary reaches storage, and never a label that repeats an identity.
    label: (value: string | null | undefined, allowed: ReadonlySet<string>) => {
      if (value == null || value.length > 64 || /[@\p{C}]/u.test(value)) return null;
      const trimmed = value.trim();

      if (!allowed.has(trimmed)) return null;
      const clean = normalize(trimmed);

      return clean !== null && !aliases.some((alias) => alias !== null && clean.includes(alias))
        ? trimmed
        : null;
    },
  };
};
