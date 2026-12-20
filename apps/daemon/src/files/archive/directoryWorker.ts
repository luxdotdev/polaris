import { createDirectoryReader, loadNative } from "./directory.ts";
import { serveDirectory } from "./cursor.ts";

serveDirectory((platform) => createDirectoryReader(() => loadNative(platform)));
