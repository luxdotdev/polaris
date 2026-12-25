/**
 * The `sources` scene (ENG-1841): Turns whose pills name one site, three, many, sites without an
 * icon, and searches that gave no links, on made-up sites. Their icons come through the real main
 * process, from the server `scripts/sourcesScreens.ts` stands up.
 */
import { TurnItem } from "@polaris/protocol";
import type { SessionModel } from "../../../store/sessionModel.ts";
import { model, session, turn, view } from "./fixtures.ts";

const I = TurnItem.cases;

const say = (id: string, text: string) => I.AssistantMessage.make({ id, text });

const fetched = (id: string, url: string) =>
  I.ToolCall.make({
    id,
    name: "WebFetch",
    kind: "fetch",
    input: { url, prompt: "Read it" },
    output: null,
    status: "completed",
  });

const searched = (
  id: string,
  query: string,
  links: ReadonlyArray<readonly [title: string, url: string]>
) =>
  I.ToolCall.make({
    id,
    name: "WebSearch",
    kind: "web-search",
    input: { query },
    output: {
      query,
      results: [{ tool_use_id: `${id}-r`, content: links.map(([title, url]) => ({ title, url })) }],
    },
    status: "completed",
  });

const MANY = [
  searched("m1", "exponential backoff with jitter for file uploads", [
    ["Retries, backoff and jitter", "https://harbor.example.com/library/backoff-and-jitter/"],
    ["Uploading large files in parts", "https://docs.lantern.example.org/storage/multipart"],
    ["inkwell/uploader: resumable uploads", "https://inkwell.example.net/lantern/uploader"],
    [
      "Why a full page of retries at the same second takes a recovering service down again, and the four ways teams have fixed it since",
      "https://www.fieldnotes.example.com/2026/11/retries-at-the-same-second-take-a-recovering-service-down-again?utm_source=feed",
    ],
    ["Backoff, explained with a queue", "https://quietsite.example.org/backoff"],
  ]),
  searched("m2", "resumable upload protocol", [
    ["Uploading large files in parts", "https://docs.lantern.example.org/storage/multipart#limits"],
    ["Resumable uploads: the draft", "https://standards.example.net/drafts/resumable-uploads"],
    ["Resume an upload after a dropped connection", "https://harbor.example.com/howto/resume"],
    ["アップロードの再開と検証", "https://kawa.example.org/articles/%E5%86%8D%E9%96%8B"],
  ]),
  fetched("m3", "https://harbor.example.com/library/backoff-and-jitter"),
  fetched("m4", "https://standards.example.net/drafts/resumable-uploads/changes"),
  searched("m5", "uploader retry defaults", [
    ["inkwell/uploader: resumable uploads", "https://inkwell.example.net/lantern/uploader/"],
  ]),
];

export const sources = (): SessionModel => {
  const s = session("s-sources", { title: "Retry flaky uploads", turnCount: 5 });
  const done = (n: number, prompt: string) => turn(s.id, n, prompt, "completed");

  return model({
    session: s,
    turns: [
      view(done(1, "What does the uploader's readme say about retries?"), [
        fetched("a1", "https://inkwell.example.net/lantern/uploader"),
        say("a2", "It retries three times, a second apart."),
      ]),
      view(done(2, "Compare the three storage docs on part sizes."), [
        fetched("b1", "https://docs.lantern.example.org/storage/multipart"),
        fetched("b2", "https://harbor.example.com/storage/parts"),
        fetched("b3", "https://standards.example.net/drafts/resumable-uploads"),
        say("b4", "All three allow parts from 5 MB; only Harbor caps their number."),
      ]),
      view(done(3, "Any write-ups on small sites?"), [
        fetched("c1", "https://quietsite.example.org/backoff"),
        fetched("c2", "https://gone.example.org/"),
        say("c3", "Two, and both suggest full jitter."),
      ]),
      view(done(4, "Has anyone reported this before?"), [
        searched("d1", "upload stalls at 99% on slow network", []),
        searched("d2", "uploader retry storm", []),
        say("d3", "I found no reports of it."),
      ]),
      view(done(5, "How should the upload client back off?"), [
        ...MANY,
        say("e1", "Use exponential backoff with full jitter, and resume from the last part."),
      ]),
    ],
  });
};
