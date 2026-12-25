/** What one phone process is asked to measure, over its stdin, and what it answers. */
import { RelayAddress } from "@polaris/protocol/relay";
import { ConnectionState } from "@polaris/protocol";
import { Schema } from "effect";
import { MARKS } from "./stages.ts";

const Job = Schema.Struct({
  relayUrl: Schema.String,
  /** The throwaway device's two secrets, as `DeviceSecrets` names them. */
  identitySeed: Schema.Uint8ArrayFromBase64,
  noiseSecret: Schema.Uint8ArrayFromBase64,
  hosts: Schema.Array(
    Schema.Struct({
      hostId: Schema.String,
      hostName: Schema.String,
      relayUrl: Schema.String,
      hostAddress: RelayAddress,
      hostNoiseKey: Schema.String,
    })
  ),
  rttMs: Schema.Number,
  samples: Schema.Number,
  scenarios: Schema.Array(Schema.String),
});

export type Job = typeof Job.Type;

const Cells = Schema.Array(
  Schema.Struct({
    scenario: Schema.String,
    hosts: Schema.Number,
    rttMs: Schema.Number,
    samples: Schema.Array(
      Schema.Struct({
        connectedMs: Schema.Number,
        snapshotMs: Schema.Number,
        shown: Schema.Array(ConnectionState),
        losses: Schema.Array(Schema.String),
        marks: Schema.NullOr(
          Schema.Struct(
            Object.fromEntries(MARKS.map((m) => [m, Schema.optionalKey(Schema.Number)]))
          )
        ),
      })
    ),
  })
);

export type Cells = typeof Cells.Type;

export const JobJson = Schema.fromJsonString(Job);

export const CellsJson = Schema.fromJsonString(Cells);
