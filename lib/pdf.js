// Minimal PDF writer: one JPEG image per page, drawn at the top-left.
// Avoids bundling a PDF library; JPEG data is embedded as-is (DCTDecode).
//
// pages: [{ jpeg: Uint8Array, imgW, imgH, pageW, pageH, drawW, drawH }]
// (pageW/pageH/drawW/drawH are in PDF points, imgW/imgH in pixels)

const enc = new TextEncoder();
const num = (n) => (Math.round(n * 100) / 100).toString();

export function buildPdf(pages) {
  const parts = [];
  const offsets = []; // offsets[objNum] = byte offset
  let length = 0;

  const push = (data) => {
    const bytes = typeof data === 'string' ? enc.encode(data) : data;
    parts.push(bytes);
    length += bytes.length;
  };
  const startObj = (n) => {
    offsets[n] = length;
    push(`${n} 0 obj\n`);
  };

  // Header; the second line has bytes > 127 so tools treat the file as binary.
  push('%PDF-1.4\n');
  push(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));

  // Object numbers: 1 catalog, 2 page tree, then 3 per page (page, contents, image).
  const pageObj = (i) => 3 + i * 3;
  const objCount = 2 + pages.length * 3;

  startObj(1);
  push('<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');

  startObj(2);
  const kids = pages.map((_, i) => `${pageObj(i)} 0 R`).join(' ');
  push(`<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>\nendobj\n`);

  pages.forEach((p, i) => {
    const pNum = pageObj(i);
    const cNum = pNum + 1;
    const iNum = pNum + 2;

    startObj(pNum);
    push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${num(p.pageW)} ${num(p.pageH)}] ` +
        `/Resources << /XObject << /Im0 ${iNum} 0 R >> >> /Contents ${cNum} 0 R >>\nendobj\n`
    );

    // PDF origin is bottom-left; place the image against the top edge.
    const content = `q ${num(p.drawW)} 0 0 ${num(p.drawH)} 0 ${num(p.pageH - p.drawH)} cm /Im0 Do Q`;
    startObj(cNum);
    push(`<< /Length ${enc.encode(content).length} >>\nstream\n${content}\nendstream\nendobj\n`);

    startObj(iNum);
    push(
      `<< /Type /XObject /Subtype /Image /Width ${p.imgW} /Height ${p.imgH} ` +
        `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${p.jpeg.length} >>\nstream\n`
    );
    push(p.jpeg);
    push('\nendstream\nendobj\n');
  });

  const xrefOffset = length;
  let xref = `xref\n0 ${objCount + 1}\n0000000000 65535 f \n`;
  for (let n = 1; n <= objCount; n++) xref += `${String(offsets[n]).padStart(10, '0')} 00000 n \n`;
  push(xref);
  push(`trailer\n<< /Size ${objCount + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`);

  return new Blob(parts, { type: 'application/pdf' });
}
