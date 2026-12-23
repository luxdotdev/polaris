import { test } from "bun:test";
import { existsSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Effect } from "effect";
import { encodeAccept, interact, runLine, withShell } from "./shellPty.testing.ts";

const zsh = Bun.which("zsh");

const autosuggestions = [
  "/opt/homebrew/share/zsh-autosuggestions/zsh-autosuggestions.zsh",
  "/usr/local/share/zsh-autosuggestions/zsh-autosuggestions.zsh",
  "/usr/share/zsh-autosuggestions/zsh-autosuggestions.zsh",
].find((path) => existsSync(path));

test.skipIf(process.platform === "win32" || !zsh || !autosuggestions)(
  "zsh-autosuggestions suggests for the line an accept leaves, not the one before it",
  () =>
    withShell(zsh!, (terminals, root) =>
      Effect.gen(function* () {
        // `_` keeps the plugin from wrapping the peek, which would clear what it reads.
        writeFileSync(
          join(root, "custom zsh/next/.zshrc"),
          `bindkey -e; PROMPT='zsh-fixture> '; cap() { printf 'CAP=<%s>\\n' "$*"; }; source '${autosuggestions}'; _peek() { zle -M "POST=<$POSTDISPLAY>"; }; zle -N _peek; bindkey '^G' _peek\n`
        );
        const pty = yield* interact(terminals, realpathSync(root));
        yield* pty.waitForPrompt();
        yield* runLine(pty, "cap newer thing", "thing", "CAP=<newer thing>");
        yield* runLine(pty, "cap older story", "story", "CAP=<older story>");

        const typed = pty.length();
        yield* pty.send("cap ol");
        yield* pty.waitFor("der story", typed, true);
        const accepted = pty.length();
        yield* pty.send(encodeAccept(pty, "ol", "new", false));

        // The fetch is asynchronous: peek until the new line's suggestion has arrived.
        while (!pty.seen(accepted).includes("POST=<er thing>")) {
          yield* pty.send("\x07");
          yield* Effect.sleep("50 millis");
        }
      })
    )
);
