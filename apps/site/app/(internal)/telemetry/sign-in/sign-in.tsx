"use client";

import { Schema } from "effect";
import { useEffect, useState } from "react";

const decodeStarted = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      deviceCode: Schema.String,
      userCode: Schema.String,
      verificationUri: Schema.String,
      interval: Schema.Number,
    })
  )
);

type State =
  | { readonly step: "idle" }
  | {
      readonly step: "waiting";
      readonly code: string;
      readonly uri: string;
      readonly deviceCode: string;
      readonly interval: number;
    }
  | { readonly step: "failed"; readonly message: string };

/** The device flow: show the code, open Polaris Cloud to approve it, poll until it's done. */
export function SignIn() {
  const [state, setState] = useState<State>({ step: "idle" });

  useEffect(() => {
    if (state.step !== "waiting") return;

    const timer = setInterval(async () => {
      const response = await fetch("/telemetry/sign-in/poll", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ deviceCode: state.deviceCode }),
      });

      if (response.status === 204) window.location.assign("/telemetry/latency");
      else if (response.status !== 202) setState({ step: "failed", message: "Not found." });
    }, state.interval * 1000);

    return () => clearInterval(timer);
  }, [state]);

  const start = async () => {
    const response = await fetch("/telemetry/sign-in/start", { method: "POST" });

    if (!response.ok) {
      setState({ step: "failed", message: "Polaris Cloud didn't answer. Try again." });

      return;
    }

    const body = decodeStarted(await response.text());

    setState({
      step: "waiting",
      code: body.userCode,
      uri: body.verificationUri,
      deviceCode: body.deviceCode,
      interval: body.interval,
    });
    window.open(body.verificationUri, "_blank", "noopener");
  };

  return (
    <div className="bg-ground text-body text-text-default flex min-h-screen items-center justify-center font-sans">
      <div className="bg-panel shadow-panel flex w-[340px] flex-col gap-3 rounded-[18px] p-5">
        <h1 className="text-heading text-text-strong">Sign in</h1>
        {state.step === "waiting" ? (
          <>
            <p>Approve this code on Polaris Cloud:</p>
            <p className="text-title text-text-strong font-mono">{state.code}</p>
            <a
              className="text-starlight-text underline"
              href={state.uri}
              target="_blank"
              rel="noopener noreferrer"
            >
              Open Polaris Cloud
            </a>
          </>
        ) : (
          <button
            type="button"
            onClick={start}
            className="rounded-control bg-primary text-label text-primary-foreground h-8 px-3"
          >
            Sign in with Polaris Cloud
          </button>
        )}
        {state.step === "failed" ? (
          <p className="text-caption text-text-subtle">{state.message}</p>
        ) : null}
      </div>
    </div>
  );
}
