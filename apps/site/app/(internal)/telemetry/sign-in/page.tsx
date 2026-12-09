import type { Metadata } from "next";
import { requireSignInAvailable } from "../../../../lib/telemetry/adminSession";
import { SignIn } from "./sign-in";

/** Gated like the dashboards' titles: without a configured gate this page is a 404 too. */
export async function generateMetadata(): Promise<Metadata> {
  await requireSignInAvailable();

  return { title: "Sign in", robots: { index: false, follow: false } };
}

export default async function SignInPage() {
  await requireSignInAvailable();

  return <SignIn />;
}
