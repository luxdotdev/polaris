import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Profile, ProfileId, Timestamp } from "@polaris/protocol";
import { profileDirectory } from "./workerClient.ts";

/** A recording directory the profile worker can complete, started a minute ago. */
export const createRecording = async (root: string) => {
  const id = ProfileId.make(crypto.randomUUID());
  const directory = await profileDirectory(root, "/checkout", id);
  await mkdir(directory, { recursive: true });

  const profile = Profile.make({
    id,
    command: "node memory",
    runtime: "node",
    pid: 123,
    turn: null,
    startedAt: Timestamp.make(new Date(Date.now() - 60_000).toISOString()),
    durationMs: 0,
    path: null,
    status: "recording",
  });

  await writeFile(join(directory, "profile.json"), JSON.stringify(profile));

  return { directory, id };
};
