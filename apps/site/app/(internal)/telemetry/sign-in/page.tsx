import type { Metadata } from "next";
import { requireSignInAvailable, START_PATH } from "../../../../lib/telemetry/adminSession";

/** Gated like the dashboards' titles: without a configured gate this page is a 404 too. */
export async function generateMetadata(): Promise<Metadata> {
  await requireSignInAvailable();

  return { title: "Sign in", robots: { index: false, follow: false } };
}

export default async function SignInPage() {
  await requireSignInAvailable();

  return (
    <main className="bg-ground text-body text-text-default flex min-h-screen items-center justify-center px-4 font-sans">
      <form
        action={START_PATH}
        method="post"
        className="bg-panel shadow-panel flex w-full max-w-[340px] flex-col gap-3 rounded-[18px] p-5"
      >
        <h1 className="text-heading text-text-strong">Sign in</h1>
        <button
          className="rounded-control bg-primary text-label text-primary-foreground h-8 px-3"
          type="submit"
        >
          Sign in with Polaris Cloud
        </button>
      </form>
    </main>
  );
}
