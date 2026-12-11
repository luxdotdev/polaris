/**
 * An answer belongs to the input it was asked for. Kept beside that input, it reads as nothing as
 * soon as the input changes (another table, Host or port), so no render shows another's answer.
 */
import { Equal, Option } from "effect";

/** An answer and the input it was asked for. */
export interface Answered<I, A> {
  readonly input: I;
  readonly value: A;
}

export const answered = <I, A>(input: I, value: A): Answered<I, A> => ({ input, value });

/** How two inputs compare: structurally by default (`Equal.equals`), so plain records work. */
export type SameInput<I> = (a: I, b: I) => boolean;

/** The answer's value when it was asked for `input`; `None` for no answer or another input's. */
export const answerFor = <I, A>(
  answer: Answered<I, A> | null | undefined,
  input: I,
  same: SameInput<I> = Equal.equals
): Option.Option<A> =>
  answer === null || answer === undefined || !same(answer.input, input)
    ? Option.none()
    : Option.some(answer.value);
