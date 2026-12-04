/**
 * Hints about sign-in from guard names and handlers' own session reads. They are never proof:
 * every guard they give is `unclear`, for the live probe to settle (README, "Sign-in").
 */
import type { Guard } from "./source.ts";

/** A guard from a hint: never `required`. */
export type Hint = Guard & { readonly signIn: "unclear" };

/** Names that look like a guard: `requireAuth`, `bearerAuth(...)`, `passport.authenticate`. */
const GUARD_NAME =
  /auth|jwt|bearer|guard|protect|login|signed_?in|admin|permission|roles?\b|require_?(user|session|login|account)|(optional|maybe|attach|load|populate)_?(user|session)|verify_?token|ensure_?(user|logged|signed)|is_?logged|clerk|passport/i;

/** Calls and reads that look up who is signed in. */
const READS_SESSION =
  /\b(auth\(\)|getServerSession|getSession|currentUser|getUser|getToken|getAuth|verifyToken|validateRequest|requireUser|requireAuth|req\.user|req\.session|req\.isAuthenticated|request\.user|c\.get\(\s*["'](user|session|jwtPayload)["']\))/;

/** camelCase and kebab names as snake words, so `isLoggedIn` matches `is_logged`. */
const words = (name: string) =>
  name
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[-.\s]/g, "_")
    .toLowerCase();

/** The name a middleware expression goes by: `requireAuth`, `bearerAuth` of `bearerAuth({...})`. */
export const middlewareName = (expression: string) => {
  const ends = [expression.indexOf("("), expression.indexOf("<")].filter((at) => at !== -1);

  return expression.slice(0, Math.min(expression.length, ...ends)).trim();
};

/** An `unclear` guard for a middleware whose name looks like one; undefined otherwise. */
export const guardOf = (expression: string, file: string, line: number): Hint | undefined => {
  const name = middlewareName(expression);

  if (!GUARD_NAME.test(words(name))) return undefined;

  return {
    signIn: "unclear",
    label: name,
    file,
    line,
    note: "looks like a sign-in guard by its name; Polaris doesn't read what it enforces",
  };
};

/** An `unclear` guard for a handler that reads the session; undefined when it doesn't. */
export const inlineGuard = (body: string, file: string, line: number): Hint | undefined => {
  const reads = READS_SESSION.exec(body);

  if (reads === null) return undefined;

  return { signIn: "unclear", label: reads[1] ?? reads[0], file, line };
};
