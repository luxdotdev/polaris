import { expect, test } from "bun:test";
import { imageAdmission } from "./imageAdmission.ts";
import { gif, png } from "../shared/raster/fixtures.testing.ts";
import { PREVIEW_IMAGE_MAX_BYTES } from "../shared/languages.ts";

const bmp = (width: number, height: number) => {
  const bytes = new Uint8Array(54);
  const data = new DataView(bytes.buffer);
  data.setUint16(0, 0x424d);
  data.setUint32(14, 40, true);
  data.setInt32(18, width, true);
  data.setInt32(22, height, true);

  return bytes;
};

const ico = (width: number, height: number) => {
  const bytes = new Uint8Array(62);
  const data = new DataView(bytes.buffer);
  data.setUint32(0, 0x10000, true);
  data.setUint16(4, 1, true);
  bytes[6] = width;
  bytes[7] = height;
  data.setUint32(14, 40, true);
  data.setUint32(18, 22, true);
  data.setUint32(22, 40, true);
  data.setInt32(26, width, true);
  data.setInt32(30, height * 2, true);

  return bytes;
};

test("Main sniffs raster MIME and rejects a small encoded decode bomb before rendering", () => {
  expect(imageAdmission(png(10, 20), "image/svg+xml")).toMatchObject({
    width: 10,
    height: 20,
    mimeType: "image/png",
  });
  expect(() => imageAdmission(png(100000, 100000), "image/png")).toThrow("decode limit");
  expect(() =>
    imageAdmission(
      gif(
        1000,
        1000,
        Array.from({ length: 150 }, () => ({ width: 1000, height: 1000 }))
      ),
      "image/gif"
    )
  ).toThrow("decode limit");
});

test("Main bounds BMP and ICO dimensions and refuses mismatched embedded icon dimensions", () => {
  expect(imageAdmission(bmp(20, -30), "image/bmp")).toMatchObject({ width: 20, height: 30 });
  expect(() => imageAdmission(bmp(100000, 100000), "image/bmp")).toThrow("decode limit");
  expect(imageAdmission(ico(16, 16), "image/x-icon")).toMatchObject({ width: 16, height: 16 });
  const malformed = ico(16, 16);
  new DataView(malformed.buffer).setInt32(26, 100000, true);
  expect(() => imageAdmission(malformed, "image/x-icon")).toThrow("icon encoding");
});

test("Main admits byte-capped SVG only as SVG and bounds its declared canvas", () => {
  const svg = new TextEncoder().encode(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 20"/>'
  );

  expect(imageAdmission(svg, "image/svg+xml")).toEqual({
    width: 10,
    height: 20,
    mimeType: "image/svg+xml",
  });
  expect(() => imageAdmission(svg, "image/png")).toThrow();
  expect(() =>
    imageAdmission(new Uint8Array(PREVIEW_IMAGE_MAX_BYTES + 1), "image/svg+xml")
  ).toThrow("file limit");
  expect(() =>
    imageAdmission(
      new TextEncoder().encode('<svg width="100000" height="100000"/>'),
      "image/svg+xml"
    )
  ).toThrow("decode limit");
});
