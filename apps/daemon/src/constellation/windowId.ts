import { CommandId } from "@polaris/protocol";

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";

/** `mcp:<uuid>`: the shape remote delegation and the Desktop App's id parsing read. */
export const WINDOW = new RegExp(`^mcp:${UUID}$`);

/**
 * An id that names one MCP tool call and its retries within the retry window, not a request
 * for good: a Dispatch under it holds only while its Tasks' Attempts stand (ENG-1224).
 */
export const windowCommandId = (uuid: string): CommandId => CommandId.make(`mcp:${uuid}`);
