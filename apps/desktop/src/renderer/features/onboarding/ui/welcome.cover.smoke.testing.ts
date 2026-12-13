/**
 * The Welcome's scene covers the whole window (ENG-1553): no bare strip where the stage's scene
 * leaves room for the sidebar and the bars.
 *
 *   node src/renderer/features/onboarding/ui/welcome.cover.smoke.testing.ts [--out <dir>]
 */
import { strict as assert } from "node:assert";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _electron } from "playwright-core";
import { createServer } from "vite";
import { stockElectronBinary } from "../../../../../scripts/lib/electron.ts";

/** A wide window and a tall one: the art is sized by the wider need, so each side is checked. */
const WINDOWS = [
  { width: 1600, height: 900 },
  { width: 1100, height: 900 },
] as const;

const at = process.argv.indexOf("--out");

const out = at === -1 ? null : (process.argv[at + 1] ?? null);

const root = await mkdtemp(join(tmpdir(), "welcome-cover-"));

const server = await createServer({
  configFile: join(import.meta.dirname, "../../../../../vite.config.ts"),
  root: import.meta.dirname,
  cacheDir: join(root, "cache"),
  server: { port: 0, host: "127.0.0.1", strictPort: false, hmr: false, watch: null },
});

interface Art {
  readonly left: number;
  readonly width: number;
}

/** The scene's background as laid out: its left edge and width in window px. */
const ART = `(() => { const s = getComputedStyle(document.querySelector('[data-testid="welcome"]')); return { left: Number.parseFloat(s.backgroundPositionX), width: Number.parseFloat(s.backgroundSize) }; })()`;

try {
  await server.listen();
  const base = `${server.resolvedUrls!.local[0]}welcome.cover.testing.html`;
  const main = join(root, "main.cjs");

  await writeFile(
    main,
    `const {app,BrowserWindow}=require('electron');app.setPath('userData',${JSON.stringify(join(root, "data"))});app.whenReady().then(()=>{const w=new BrowserWindow({show:false,useContentSize:true,width:1600,height:900,webPreferences:{sandbox:true}});w.loadURL(${JSON.stringify(base)});});`
  );
  const app = await _electron.launch({ executablePath: stockElectronBinary(), args: [main] });

  try {
    const page = await app.firstWindow();
    const errors: string[] = [];

    page.on("pageerror", (e) => errors.push(e.message));

    for (const size of WINDOWS) {
      await page.setViewportSize(size);

      for (const theme of ["dark", "midnight", "light"]) {
        const name = `${size.width}x${size.height} ${theme}`;

        await page.goto(`${base}?theme=${theme}`);
        await page.getByTestId("get-started").waitFor();
        const art = await page.evaluate<Art>(ART);
        // Scenes are 16:10, anchored at the window's foot.
        const top = size.height - art.width / 1.6;

        assert.ok(art.left <= 0.5, `${name}: the art starts at ${art.left}, not the window's edge`);
        assert.ok(
          art.left + art.width >= size.width - 0.5,
          `${name}: the art ends at ${art.left + art.width}`
        );
        assert.ok(top <= 0.5, `${name}: the art's top is at ${top}`);

        if (out !== null) {
          await mkdir(out, { recursive: true });
          await page.screenshot({ path: join(out, `welcome-${name.replace(/\W+/g, "-")}.png`) });
        }
      }
    }

    assert.deepEqual(errors, []);
    console.log("Welcome: the scene's art covers the whole window in every theme.");
  } finally {
    await app.close();
  }
} finally {
  await server.close();
  await rm(root, { recursive: true, force: true });
}
