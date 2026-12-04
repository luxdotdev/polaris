/** What the code implies about sign-in: guard and middleware names, and handlers' own checks. */
import type { Guard } from "./source.ts";

/** Names that guard a route: `requireAuth`, `bearerAuth(...)`, `passport.authenticate`, `withAuth`. */
const GUARD_NAME =
  /auth|jwt|bearer|guard|protect|login|signed_?in|admin|permission|roles?\b|require_?(user|session|login|account)|(optional|maybe|attach|load|populate)_?(user|session)|verify_?token|ensure_?(user|logged|signed)|is_?logged|clerk|passport/i;

/** A guard that lets anonymous requests through: `optionalAuth`, `attachUser`, `maybeAuth`. */
const LENIENT = /optional|maybe|soft|attach|populate|load|try|public/i;

/** Calls and reads that look up who is signed in. */
const READS_SESSION =
  /\b(auth\(\)|getServerSession|getSession|currentUser|getUser|getToken|getAuth|verifyToken|validateRequest|requireUser|requireAuth|req\.user|req\.session|req\.isAuthenticated|request\.user|c\.get\(\s*["'](user|session|jwtPayload)["']\))/;

/** Ways a handler turns away an anonymous request. */
const REFUSES =
  /\b(401|403)\b|unauthori[sz]ed|forbidden|redirectToSignIn|\.protect\(|requireUser\(|requireAuth\(|redirect\(\s*["'`][^"'`]*(login|sign-?in|signin|auth)/i;

/** camelCase and kebab names as snake words, so `isLoggedIn` matches `is_logged`. */
const words = (name: string) =>
  name
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[-.\s]/g, "_")
    .toLowerCase();

/** The name a middleware expression goes by: `requireAuth`, `bearerAuth` of `bearerAuth({...})`. */
export const middlewareName = (expression: string) =>
  expression.replace(/\(.*$/s, "").replace(/<.*$/s, "").trim();

/** A guard for a middleware or guard expression, or undefined when its name implies none. */
export const guardOf = (expression: string, file: string, line: number): Guard | undefined => {
  const name = middlewareName(expression);
  const snake = words(name);

  if (!GUARD_NAME.test(snake)) return undefined;

  return {
    signIn: LENIENT.test(snake) ? "unclear" : "required",
    label: name,
    file,
    line,
  };
};

/** What a handler's own body does: refuses without a session, only reads one, or neither. */
export const inlineGuard = (body: string, file: string, line: number): Guard | undefined => {
  const reads = READS_SESSION.exec(body);

  if (reads === null) return undefined;

  return {
    signIn: REFUSES.test(body) ? "required" : "unclear",
    label: reads[1] ?? reads[0],
    file,
    line,
  };
};
