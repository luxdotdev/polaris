import { Predicate, type Schema } from "effect";

export interface CrashStack {
  readonly stack: string;
  readonly message: string;
  readonly name?: string;
}

export const crashStackOf = (value: Error | Schema.Json | undefined): CrashStack | null => {
  if (!(value instanceof Error)) return null;
  const { stack, name, message } = value;

  return Predicate.isString(stack) && Predicate.isString(name) && Predicate.isString(message)
    ? { stack, name, message }
    : null;
};
