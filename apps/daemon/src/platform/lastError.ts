const ATTEMPTS = 5;

/** A Win32 call's result and the error it failed with, 0 when it succeeded. */
export interface CallOutcome<Result> {
  readonly result: Result;
  readonly error: number;
}

/**
 * Runs a Win32 call and reads why it failed. Bun can clear
 * the thread's last error before `GetLastError` runs (ADR 0152), so a failure that reads 0
 * runs again. Only for calls that change nothing when they fail.
 */
export const callWithLastError = <Result>(
  call: () => Result,
  failed: (result: Result) => boolean,
  lastError: () => number
): CallOutcome<Result> => {
  for (let attempt = 1; ; attempt++) {
    const result = call();

    if (!failed(result)) return { result, error: 0 };
    const error = lastError();

    if (error !== 0 || attempt === ATTEMPTS) return { result, error };
  }
};
