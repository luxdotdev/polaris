/** The colour pairs thread draws, measured by theme/contrast.test.ts. */
import { type ColourPair, onAnySurface, pairsOf } from "../theme/pairs.ts";
import { BESIDE_WORDS, DECORATION } from "../theme/reasons.ts";

const COMPOSER = "thread/Composer.tsx";

const PENDING_REQUESTS = "thread/PendingRequests.tsx";

const ROW = "thread/Row.tsx";

const SECRET_CARD = "thread/SecretCard.tsx";

const THREAD_SCREEN = "thread/ThreadScreen.tsx";

const TRANSCRIPT_ENDS = "thread/TranscriptEnds.tsx";

const TRANSCRIPT_CARDS = "thread/TranscriptCards.tsx";

export const THREAD_PAIRS: ReadonlyArray<ColourPair> = [
  ...onAnySurface(COMPOSER, "text", "text", [
    "textSubtle",
    "textDefault",
    "failedText",
    "textStrong",
  ]),
  ...onAnySurface(COMPOSER, "the message's placeholder", "text", ["textSubtle"]),
  ...onAnySurface(PENDING_REQUESTS, "text", "text", [
    "textSubtle",
    "needsYouText",
    "textDefault",
    "failedText",
  ]),
  ...pairsOf(PENDING_REQUESTS, "a filled answer", "text", ["bg"], ["textStrong"]),
  ...onAnySurface(PENDING_REQUESTS, "the request's spark", "exempt", ["needsYou"], {
    reason: BESIDE_WORDS,
  }),
  ...onAnySurface(ROW, "text", "text", ["textSubtle", "failedText", "textStrong", "textDefault"]),
  ...onAnySurface(ROW, "a row's chevron", "exempt", ["textFaint"], { reason: DECORATION }),
  ...onAnySurface(ROW, "a Critical's ◆", "symbol", ["severityCritical"]),
  ...onAnySurface(SECRET_CARD, "text", "text", [
    "textSubtle",
    "needsYouText",
    "textStrong",
    "textDefault",
  ]),
  ...onAnySurface(SECRET_CARD, "marks", "symbol", ["textSubtle"]),
  ...pairsOf(SECRET_CARD, "a filled answer", "text", ["bg"], ["textStrong"]),
  ...onAnySurface(SECRET_CARD, "the secret's placeholder", "text", ["textSubtle"]),
  ...onAnySurface(SECRET_CARD, "the lock", "exempt", ["needsYou"], { reason: BESIDE_WORDS }),
  ...onAnySurface(THREAD_SCREEN, "text", "text", ["textSubtle"]),
  ...onAnySurface(TRANSCRIPT_ENDS, "text", "text", ["textStrong", "textSubtle"]),
  ...onAnySurface(TRANSCRIPT_ENDS, "a Critical's rule", "symbol", ["severityCritical"]),
  ...onAnySurface(TRANSCRIPT_CARDS, "text", "text", [
    "textDefault",
    "textSubtle",
    "needsYouText",
    "failedText",
    "acceptedText",
    "textStrong",
  ]),
  ...onAnySurface(TRANSCRIPT_CARDS, "marks", "symbol", ["starlight"]),
  ...onAnySurface(TRANSCRIPT_CARDS, "the accepted dot", "exempt", ["accepted"], {
    reason: BESIDE_WORDS,
  }),
];
