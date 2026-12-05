/**
 * What `tools/list` answers, from `REMOTE_CATALOG` alone (README: The Remote catalog), so it
 * is the same for every agent and works with every Host offline.
 */
import { REMOTE_CATALOG, REMOTE_PROMPT_MAX, REMOTE_SESSION_WAIT_MAX_S } from "@polaris/protocol";

const hostName = {
  type: "string",
  pattern: "^[A-Za-z0-9][A-Za-z0-9 ._-]{0,39}$",
  description: "A host's name as hosts lists it; case ignored.",
};

const requestId = {
  type: "string",
  pattern: "^[A-Za-z0-9_-]{1,64}$",
  description: "Any id of yours: a retry with the same id never acts twice.",
};

const HOSTS_SCHEMA = { type: "object", properties: {}, additionalProperties: false };

const DELEGATE_SCHEMA = {
  type: "object",
  properties: {
    host: {
      ...hostName,
      description: `${hostName.description} Leave it out when the user has one host.`,
    },
    workspace: {
      type: "string",
      minLength: 1,
      maxLength: 200,
      description: "A workspace's name on that host, as hosts lists it; case ignored.",
    },
    prompt: {
      type: "string",
      minLength: 1,
      maxLength: REMOTE_PROMPT_MAX,
      description: "What the session's agent should do: its first turn.",
    },
    harness: {
      type: "string",
      maxLength: 40,
      description: "A harness hosts lists for that host. Default: the host's default.",
    },
    model: {
      type: "string",
      maxLength: 100,
      description: "A model hosts lists under that harness. Default: the harness's own.",
    },
    worktree: {
      type: "boolean",
      description:
        "Default true: a new worktree on a branch the host names. False works in the workspace's own checkout.",
    },
    requestId,
  },
  required: ["workspace", "prompt"],
  additionalProperties: false,
};

const SESSION_SCHEMA = {
  type: "object",
  properties: {
    host: {
      ...hostName,
      description: `${hostName.description} Default: the host that has the session.`,
    },
    session: {
      type: "string",
      minLength: 1,
      maxLength: 200,
      description:
        "The name delegate or hosts gave: a session id, a unique prefix of 6 or more characters, or its exact title.",
    },
    wait: {
      type: "integer",
      minimum: 0,
      maximum: REMOTE_SESSION_WAIT_MAX_S,
      description: `Seconds to hold the call until the session stops working (0–${REMOTE_SESSION_WAIT_MAX_S}). Default 0.`,
    },
    reply: {
      type: "string",
      minLength: 1,
      maxLength: REMOTE_PROMPT_MAX,
      description:
        "A new turn to send before reading. To a session you did not start, it waits for the user's approval.",
    },
    file: {
      type: "string",
      minLength: 1,
      maxLength: 1000,
      description:
        "A path from the session's Changes list: returns that file's whole diff instead of the transcript.",
    },
    requestId: { ...requestId, description: `Only with reply. ${requestId.description}` },
  },
  required: ["session"],
  additionalProperties: false,
};

export const TOOLS = [
  { name: "hosts", ...REMOTE_CATALOG.hosts, inputSchema: HOSTS_SCHEMA },
  { name: "delegate", ...REMOTE_CATALOG.delegate, inputSchema: DELEGATE_SCHEMA },
  { name: "session", ...REMOTE_CATALOG.session, inputSchema: SESSION_SCHEMA },
];

export const INSTRUCTIONS =
  "Polaris runs coding agents on the user's own machines (hosts). Call hosts first; delegate starts work on one; session follows it. Only the user can approve what a session asks for.";
