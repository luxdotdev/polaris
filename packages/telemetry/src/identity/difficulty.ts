import { Schema } from "effect";

/** The original v1 target; Reports and Diagnostics still carry this proof. */
export const INSTALLATION_POW_DIFFICULTY_BITS = 17;

/** Registration never asks a sender to do more work than this. */
export const MAX_REGISTRATION_POW_DIFFICULTY_BITS = 26;

export const RegistrationDifficulty = Schema.Int.check(
  Schema.isBetween({
    minimum: INSTALLATION_POW_DIFFICULTY_BITS,
    maximum: MAX_REGISTRATION_POW_DIFFICULTY_BITS,
  })
);

export const REGISTRATION_POW_HEADER = "Telemetry-PoW-Bits";

export const REGISTRATION_POW_STATUS = 428;
