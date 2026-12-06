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
      description:
        "For a new session: a workspace's name on that host, as hosts lists it; case ignored. Pass workspace or session, not both.",
    },
    session: {
      type: "string",
      minLength: 1,
      maxLength: 200,
      description:
        "For more work: a session you started, as hosts lists it under Your sessions; prompt becomes its next turn. Others are refused (delegate a new one instead).",
    },
    prompt: {
      type: "string",
      minLength: 1,
      maxLength: REMOTE_PROMPT_MAX,
      description: "What the session's agent should do: a new session's first turn, or its next.",
    },
    harness: {
      type: "string",
      maxLength: 40,
      description:
        "New sessions only: a harness hosts lists for that host. Default: the host's default.",
    },
    model: {
      type: "string",
      maxLength: 100,
      description:
        "New sessions only: a model hosts lists under that harness. Default: the harness's own.",
    },
    worktree: {
      type: "boolean",
      description:
        "New sessions only. Default true: a new worktree on a branch the host names. False works in the workspace's own checkout.",
    },
    requestId,
  },
  required: ["prompt"],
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
    file: {
      type: "string",
      minLength: 1,
      maxLength: 1000,
      description:
        "A path from the session's Changes list: returns that file's whole diff instead of the transcript.",
    },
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
  "Polaris runs coding agents on the user's own machines (hosts). Call hosts first; delegate hands work to one; session follows it and only reads. Only the user can approve what a session asks for.";
