/** The header the Feedback index and each Feedback's page share. */
import type { ReactNode } from "react";
import { devAdmin, SIGN_OUT_PATH } from "../../../../../lib/telemetry/adminSession";

const quietControl =
  "rounded-control text-label text-text-subtle hover:bg-fill-hover hover:text-text-default px-3 py-1.5";

export function FeedbackFrame({
  detail,
  action,
  children,
}: {
  readonly detail?: ReactNode;
  readonly action?: { readonly label: string; readonly href: string };
  readonly children: ReactNode;
}) {
  return (
    <div className="bg-ground text-body text-text-default min-h-screen font-sans">
      <div className="mx-auto flex max-w-[880px] flex-col gap-3 px-4 py-5 sm:px-6">
        <header className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2">
            <h1 className="text-title text-text-strong">Feedback</h1>
            <span className="border-hairline text-caption text-text-subtle rounded-full border px-2 py-0.5">
              Internal
            </span>
            {detail}
          </div>
          <div className="flex flex-wrap items-center gap-1">
            {action === undefined ? null : (
              <a className={quietControl} href={action.href}>
                {action.label}
              </a>
            )}
            {devAdmin(process.env) === null ? (
              <form action={SIGN_OUT_PATH} method="post">
                <button className={quietControl} type="submit">
                  Sign out all sessions
                </button>
              </form>
            ) : null}
          </div>
        </header>
        <main className="flex flex-col gap-2">{children}</main>
      </div>
    </div>
  );
}
