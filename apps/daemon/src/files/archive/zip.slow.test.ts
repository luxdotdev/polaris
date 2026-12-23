import { expect } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { tempDir } from "../../git/testing.ts";
import { posixTest } from "../../platform/testing.ts";
import { endRecord, header } from "./zip.ts";

posixTest("system Python zipfile")(
  "an independent reader opens all 65,536 entries through the ZIP64 directory",
  () => {
    // Exercise the real record writers without creating 65,536 directories on disk.
    const locals: Buffer[] = [];
    const central: Buffer[] = [];
    let offset = 0;
    let size = 0;

    for (let i = 0; i < 65_536; i++) {
      const entry = { name: `${i}/`, size: 0, offset, mode: 0o755, modified: 0, crc: 0 };
      const local = header(entry, false);
      const record = header(entry, true);
      locals.push(local);
      central.push(record);
      offset += local.length;
      size += record.length;
    }

    const path = join(tempDir(), "many.zip");
    writeFileSync(
      path,
      Buffer.concat([...locals, ...central, endRecord(locals.length, offset, size)])
    );

    const reader = Bun.spawnSync([
      "python3",
      "-c",
      `import sys, zipfile
with zipfile.ZipFile(sys.argv[1]) as archive:
    print(len(archive.infolist()), archive.read('0/'), archive.read('65535/'))`,
      path,
    ]);

    expect(reader.exitCode, reader.stderr.toString()).toBe(0);
    expect(reader.stdout.toString().trim()).toBe("65536 b'' b''");
  },
  60_000
);
