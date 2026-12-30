// Small PDF writer: one JPEG picture per page, plus optional invisible text over it.
// Avoids bundling a PDF library; JPEG data is embedded as-is (DCTDecode).
//
// pages: [{ jpeg: Uint8Array, imgW, imgH, pageW, pageH, drawX, drawW, drawH, words, links }]
// words: [{ text, x, y, w, h }], links: [{ url, x, y, w, h }]
// Sizes are in PDF points from the top-left corner of the page; imgW/imgH in pixels.
import { buildBlankFont, CHAR_WIDTH, ASCENT, DESCENT } from './blankfont.js';

const enc = new TextEncoder();
const num = (n) => (Math.round(n * 100) / 100).toString();
const hex4 = (n) => n.toString(16).padStart(4, '0');

async function deflate(data) {
  const stream = new Blob([data]).stream().pipeThrough(new CompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

// Numbers the characters in use, so any alphabet fits in one font.
class CharCodes {
  codes = new Map();

  encode(text) {
    let out = '';
    for (const char of text) {
      let code = this.codes.get(char);
      if (code === undefined) {
        if (this.codes.size >= 65000) continue;
        code = this.codes.size + 1;
        this.codes.set(char, code);
      }
      out += hex4(code);
    }
    return out;
  }

  // Tells PDF viewers which character each number stands for.
  toUnicodeMap() {
    const lines = [...this.codes].map(([char, code]) => {
      let utf16 = '';
      for (let i = 0; i < char.length; i++) utf16 += hex4(char.charCodeAt(i));
      return `<${hex4(code)}> <${utf16}>`;
    });
    let map =
      '/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n' +
      '/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n' +
      '/CMapName /Adobe-Identity-UCS def\n/CMapType 2 def\n' +
      '1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n';
    for (let i = 0; i < lines.length; i += 100) {
      const block = lines.slice(i, i + 100);
      map += `${block.length} beginbfchar\n${block.join('\n')}\nendbfchar\n`;
    }
    return `${map}endcmap\nCMapName currentdict /CMap defineresource pop\nend\nend\n`;
  }
}

function textOperators(words, pageH, codes) {
  const out = ['BT 3 Tr']; // 3 = invisible
  for (const { text, x, y, w, h } of words) {
    const count = [...text].length;
    if (!count || !(w > 0) || !(h > 0)) continue;
    // Stretch the fixed-width characters so the word covers exactly its place in the picture.
    const stretch = (w / ((count * CHAR_WIDTH * h) / 1000)) * 100;
    const baseline = pageH - y - (h * ASCENT) / 1000;
    out.push(`/F1 ${num(h)} Tf ${num(stretch)} Tz 1 0 0 1 ${num(x)} ${num(baseline)} Tm <${codes.encode(`${text} `)}> Tj`);
  }
  out.push('ET');
  return out.join('\n');
}

function linkAnnotation({ url, x, y, w, h }, pageH) {
  const uri = url.replace(/[^\x21-\x7e]/gu, encodeURIComponent).replace(/[\\()]/g, '\\$&');
  const rect = [x, pageH - y - h, x + w, pageH - y].map(num).join(' ');
  return `<< /Type /Annot /Subtype /Link /Rect [${rect}] /Border [0 0 0] /A << /S /URI /URI (${uri}) >> >>`;
}

export async function buildPdf(pages) {
  const parts = [];
  const offsets = []; // offsets[objNum] = byte offset
  let length = 0;

  const push = (data) => {
    const bytes = typeof data === 'string' ? enc.encode(data) : data;
    parts.push(bytes);
    length += bytes.length;
  };
  const writeObj = (n, content) => {
    offsets[n] = length;
    push(`${n} 0 obj\n${content}\nendobj\n`);
  };
  const writeStream = (n, dict, data) => {
    offsets[n] = length;
    push(`${n} 0 obj\n<< ${dict} /Length ${data.length} >>\nstream\n`);
    push(data);
    push('\nendstream\nendobj\n');
  };

  // Header; the second line has bytes > 127 so tools treat the file as binary.
  push('%PDF-1.5\n');
  push(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));

  // Object numbers: 1 catalog, 2 page tree, 3 per page (page, contents, image), then the font.
  const pageObj = (i) => 3 + i * 3;
  const fontObj = 3 + pages.length * 3;
  const hasText = pages.some((p) => p.words?.length);
  const codes = new CharCodes();

  writeObj(1, '<< /Type /Catalog /Pages 2 0 R >>');
  const kids = pages.map((_, i) => `${pageObj(i)} 0 R`).join(' ');
  writeObj(2, `<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`);

  for (const [i, p] of pages.entries()) {
    const n = pageObj(i);
    const font = hasText ? `/Font << /F1 ${fontObj} 0 R >> ` : '';
    const annots = p.links?.length ? `/Annots [${p.links.map((l) => linkAnnotation(l, p.pageH)).join('\n')}] ` : '';
    writeObj(
      n,
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${num(p.pageW)} ${num(p.pageH)}] ${annots}` +
        `/Resources << ${font}/XObject << /Im0 ${n + 2} 0 R >> >> /Contents ${n + 1} 0 R >>`
    );
    // PDF origin is bottom-left; place the image against the top edge.
    let content = `q ${num(p.drawW)} 0 0 ${num(p.drawH)} ${num(p.drawX || 0)} ${num(p.pageH - p.drawH)} cm /Im0 Do Q`;
    if (p.words?.length) content += `\n${textOperators(p.words, p.pageH, codes)}`;
    writeStream(n + 1, '/Filter /FlateDecode', await deflate(content));
    writeStream(
      n + 2,
      `/Type /XObject /Subtype /Image /Width ${p.imgW} /Height ${p.imgH} ` +
        '/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode',
      p.jpeg
    );
  }

  if (hasText) {
    const [type0, cidFont, descriptor, fontFile, toUnicode, glyphMap] = [0, 1, 2, 3, 4, 5].map((i) => fontObj + i);
    writeObj(
      type0,
      `<< /Type /Font /Subtype /Type0 /BaseFont /BlankText /Encoding /Identity-H ` +
        `/DescendantFonts [${cidFont} 0 R] /ToUnicode ${toUnicode} 0 R >>`
    );
    writeObj(
      cidFont,
      `<< /Type /Font /Subtype /CIDFontType2 /BaseFont /BlankText ` +
        `/CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> ` +
        `/FontDescriptor ${descriptor} 0 R /DW ${CHAR_WIDTH} /CIDToGIDMap ${glyphMap} 0 R >>`
    );
    writeObj(
      descriptor,
      `<< /Type /FontDescriptor /FontName /BlankText /Flags 5 /FontBBox [0 ${DESCENT} ${CHAR_WIDTH} ${ASCENT}] ` +
        `/ItalicAngle 0 /Ascent ${ASCENT} /Descent ${DESCENT} /CapHeight ${ASCENT} /StemV 80 /FontFile2 ${fontFile} 0 R >>`
    );
    const font = buildBlankFont();
    writeStream(fontFile, `/Length1 ${font.length}`, font);
    writeStream(toUnicode, '/Filter /FlateDecode', await deflate(codes.toUnicodeMap()));
    // Every character uses glyph 1.
    const map = new Uint8Array((codes.codes.size + 1) * 2);
    for (let i = 3; i < map.length; i += 2) map[i] = 1;
    writeStream(glyphMap, '/Filter /FlateDecode', await deflate(map));
  }

  const xrefOffset = length;
  let xref = `xref\n0 ${offsets.length}\n0000000000 65535 f \n`;
  for (let n = 1; n < offsets.length; n++) xref += `${String(offsets[n]).padStart(10, '0')} 00000 n \n`;
  push(xref);
  push(`trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`);

  return new Blob(parts, { type: 'application/pdf' });
}
