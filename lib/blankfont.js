// Builds a tiny TrueType font whose glyphs are all empty. PDFs use it for the invisible
// text that lies over the picture of the page, so the text can be selected and searched.
// Every character is half as wide as the font size, 0.8 above and 0.2 below the baseline.

export const CHAR_WIDTH = 500; // per 1000 units
export const ASCENT = 800;
export const DESCENT = -200;

const u16 = (...values) => values.flatMap((v) => [(v >> 8) & 255, v & 255]);
const u32 = (...values) => values.flatMap((v) => [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255]);

function checksum(bytes) {
  let sum = 0;
  for (let i = 0; i < bytes.length; i += 4) {
    sum = (sum + (((bytes[i] << 24) | (bytes[i + 1] << 16) | (bytes[i + 2] << 8) | bytes[i + 3]) >>> 0)) >>> 0;
  }
  return sum;
}

export function buildBlankFont() {
  const tables = {
    glyf: u32(0),
    head: [
      ...u32(0x00010000, 0x00010000, 0 /* checksum, filled in below */, 0x5f0f3cf5),
      ...u16(0, 1000), // flags, units per em
      ...u32(0, 0, 0, 0), // created, modified
      ...u16(0, DESCENT, CHAR_WIDTH, ASCENT), // bounding box
      ...u16(0, 8, 2, 0, 0), // style, smallest size, direction, short loca, glyph format
    ],
    hhea: [...u32(0x00010000), ...u16(ASCENT, DESCENT, 0, CHAR_WIDTH, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 2)],
    hmtx: u16(CHAR_WIDTH, 0, CHAR_WIDTH, 0),
    loca: u16(0, 0, 0), // both glyphs are empty
    maxp: [...u32(0x00010000), ...u16(2, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0)],
  };

  const names = Object.keys(tables); // must be in alphabetical order
  const header = [...u32(0x00010000), ...u16(names.length, 64, 2, names.length * 16 - 64)];
  const body = [];
  const bodyStart = header.length + names.length * 16;
  let headOffset = 0;
  for (const name of names) {
    const data = tables[name];
    const length = data.length;
    while (data.length % 4) data.push(0);
    if (name === 'head') headOffset = bodyStart + body.length;
    header.push(...[...name].map((c) => c.charCodeAt(0)), ...u32(checksum(data), bodyStart + body.length, length));
    body.push(...data);
  }
  const font = [...header, ...body];
  font.splice(headOffset + 8, 4, ...u32((0xb1b0afba - checksum(font)) >>> 0));
  return new Uint8Array(font);
}
