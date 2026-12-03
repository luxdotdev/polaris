/** A generated PDF with real xrefs, selectable text and an external link; no borrowed document. */
export function fixturePdf(count = 500) {
  const objects: string[] = [];

  const add = (body: string) => {
    objects.push(body);

    return objects.length;
  };

  add("<< /Type /Catalog /Pages 2 0 R >>");
  const pages = Array.from({ length: count }, (_, index) => 5 + index * 2);
  add(`<< /Type /Pages /Count ${count} /Kids [${pages.map((id) => `${id} 0 R`).join(" ")}] >>`);
  add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  add(
    "<< /Type /Annot /Subtype /Link /Rect [50 650 260 675] /A << /S /URI /URI (https://mozilla.org/) >> >>"
  );

  for (let page = 1; page <= count; page++) {
    const stream = `BT /F1 24 Tf 50 730 Td (Polaris PDF / Page ${page}) Tj 0 -50 Td /F1 14 Tf (Find Polaris. Select this text.) Tj 0 -25 Td (Open Mozilla) Tj ET\n`;
    const id = objects.length + 1;
    add(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${id + 1} 0 R /Annots [4 0 R] >>`
    );
    add(`<< /Length ${stream.length} >>\nstream\n${stream}endstream`);
  }

  let source = "%PDF-1.7\n";
  const offsets = [0];

  for (const [index, object] of objects.entries()) {
    offsets.push(source.length);
    source += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }

  const xref = source.length;
  source += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets
    .slice(1)
    .map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`)
    .join("")}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;

  return new TextEncoder().encode(source);
}
