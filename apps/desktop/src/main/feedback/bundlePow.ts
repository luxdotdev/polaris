/** Shim until S1 lands `solveDiagnosticsBundleProofOfWork` in `@polaris/feedback` (ENG-1674). */
import {
  type DiagnosticsBundleRef,
  type FeedbackProofOfWork,
  FEEDBACK_POW_DIFFICULTY_BITS,
} from "@polaris/feedback";
import { solveProofOfWork } from "@polaris/telemetry/identity";

export const solveDiagnosticsBundleProofOfWork = (
  ref: DiagnosticsBundleRef
): Promise<FeedbackProofOfWork> =>
  solveProofOfWork(
    new TextEncoder().encode(`polaris.feedback.diagnostics.pow.v1\0${ref.sha256Hex}`),
    FEEDBACK_POW_DIFFICULTY_BITS
  );
