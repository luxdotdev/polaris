"use client";

/** Three moments of a day on the phone, side by side: the lock screen, Home and a thread. */
import type { ReactNode } from "react";
import { PhoneFrame } from "./phone-frame";
import { HomeScreen } from "./phone-home";
import { Ridge, TabBar } from "./phone-kit";
import { SurfaceScreen } from "./phone-surfaces";
import { Composer, Thread, ThreadHeader } from "./phone-voice";

const ZOOM = 0.74;

function Moment({
  time,
  caption,
  children,
}: {
  readonly time: string;
  readonly caption: string;
  readonly children: ReactNode;
}) {
  return (
    <div className="flex shrink-0 snap-center flex-col items-center gap-3">
      {children}
      <p className="text-site-kicker max-w-[210px] text-center text-[13px] leading-5">
        <span className="text-site-copy font-mono">{time}</span> · {caption}
      </p>
    </div>
  );
}

const noop = () => undefined;

/** The phone at three points of a day; the row scrolls sideways on a narrow screen. */
export function PhoneGlance() {
  return (
    <figure
      aria-label="The phone at three points of a day: the lock screen, Home and a thread"
      className="not-prose my-8"
    >
      <div className="-mx-4 flex snap-x snap-mandatory gap-5 overflow-x-auto px-4 pb-2 sm:justify-center">
        <Moment time="10:15" caption="The Live Activity: three agents at work">
          <PhoneFrame label="The lock screen with the Live Activity" lockScreen zoom={ZOOM}>
            <SurfaceScreen surface="live" />
          </PhoneFrame>
        </Moment>
        <Moment time="12:05" caption="Home: the same request waits on the needs you card">
          <PhoneFrame label="Home with a waiting request" zoom={ZOOM}>
            <HomeScreen step={1} onAnswer={noop} />
            <Ridge />
            <TabBar reviewCount={2} />
          </PhoneFrame>
        </Moment>
        <Moment time="16:20" caption="A thread: steer a running turn by voice">
          <PhoneFrame label="An agent session's thread" zoom={ZOOM}>
            <ThreadHeader />
            <Thread phase="sent" />
            <Composer phase="idle" heard={0} onMic={noop} onSend={noop} />
          </PhoneFrame>
        </Moment>
      </div>
    </figure>
  );
}
