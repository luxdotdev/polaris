import { defaultSignInDeps, signOut } from "../../../../lib/telemetry/adminSignIn";

export function POST(request: Request) {
  return signOut(request, defaultSignInDeps());
}
