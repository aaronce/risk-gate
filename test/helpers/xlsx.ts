// Builds a small, synthetic State Street style "navhist" workbook for the tests, so no vendor file is stored in the repository.
// Layout (what src/adapters/ssga.ts reads): a title block, a header row ("Date", "NAV", "Shares Outstanding", "Total Net Assets"), data rows
// NEWEST FIRST (dates as "d-Mon-yyyy" text through the shared strings table, numbers as numeric cells), then a disclaimer block.
// The numbers come from the derived series in the golden fixtures; the container is written here with node:zlib (deflate-raw).
import { crc32, deflateRawSync } from "node:zlib";

const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const textDate = (iso: string) => `${Number(iso.slice(8, 10))}-${MON[Number(iso.slice(5, 7)) - 1]}-${iso.slice(0, 4)}`;
/** Excel serial day number for an ISO date. */
export const serialDate = (iso: string) => Math.round(Date.parse(`${iso}T00:00:00Z`) / 86_400_000) + 25569;

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export interface NavRow {
  date: string;
  nav: number | null;
  shares: number | null;
  tna: number | null;
}
export interface BuildOptions {
  /** write dates as Excel serial numbers instead of d-Mon-yyyy text */
  serialDates?: boolean;
  /** header cell texts; override to simulate a layout change */
  header?: string[];
  /** omit the header row entirely */
  noHeader?: boolean;
  /** put the data in columns B..E instead of A..D */
  shiftColumns?: boolean;
}

function zip(files: { name: string; data: Uint8Array; deflate: boolean }[]): Uint8Array {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const f of files) {
    const name = Buffer.from(f.name);
    const body = f.deflate ? deflateRawSync(f.data) : Buffer.from(f.data);
    const method = f.deflate ? 8 : 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc32(f.data), 14); local.writeUInt32LE(body.length, 18); local.writeUInt32LE(f.data.length, 22); local.writeUInt16LE(name.length, 26);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(20, 4); cd.writeUInt16LE(20, 6); cd.writeUInt16LE(method, 10);
    cd.writeUInt32LE(crc32(f.data), 16); cd.writeUInt32LE(body.length, 20); cd.writeUInt32LE(f.data.length, 24); cd.writeUInt16LE(name.length, 28); cd.writeUInt32LE(offset, 42);
    parts.push(local, name, body);
    central.push(cd, name);
    offset += local.length + name.length + body.length;
  }
  const cdBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(cdBuf.length, 12); end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...parts, cdBuf, end]));
}

/** `rows` in ANY order; they are written newest first, as the real file does. */
export function buildNavhistXlsx(rows: NavRow[], opts: BuildOptions = {}): Uint8Array {
  const strings: string[] = [];
  const sIdx = (s: string) => {
    let i = strings.indexOf(s);
    if (i < 0) strings.push(s), (i = strings.length - 1);
    return i;
  };
  const cols = opts.shiftColumns ? ["B", "C", "D", "E"] : ["A", "B", "C", "D"];
  const sCell = (c: string, r: number, s: string) => `<c r="${c}${r}" t="s"><v>${sIdx(s)}</v></c>`;
  // a missing value is written as the text "-" (a non-numeric placeholder, parsed to NaN)
  const nCell = (c: string, r: number, v: number | null) => (v === null ? sCell(c, r, "-") : `<c r="${c}${r}"><v>${v}</v></c>`);
  const xmlRows: string[] = [];
  let r = 1;
  xmlRows.push(`<row r="${r}">${sCell("A", r, "SPDR S&P 500 ETF Trust (synthetic test workbook)")}</row>`);
  r += 2;
  if (!opts.noHeader) {
    const h = opts.header ?? ["Date", "NAV", "Shares Outstanding", "Total Net Assets"];
    xmlRows.push(`<row r="${r}">${h.map((t, i) => sCell(cols[i], r, t)).join("")}</row>`);
    r++;
  }
  const sorted = [...rows].sort((a, b) => (a.date < b.date ? 1 : -1));
  for (const x of sorted) {
    const d = opts.serialDates ? nCell(cols[0], r, serialDate(x.date)) : sCell(cols[0], r, textDate(x.date));
    xmlRows.push(`<row r="${r}">${d}${nCell(cols[1], r, x.nav)}${nCell(cols[2], r, x.shares)}${nCell(cols[3], r, x.tna)}</row>`);
    r++;
  }
  r++;
  xmlRows.push(`<row r="${r}">${sCell("A", r, "Synthetic data for tests. Not market data.")}</row>`);
  const enc = (s: string) => new TextEncoder().encode(s);
  const X = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
  const sheet = `${X}<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${xmlRows.join("")}</sheetData></worksheet>`;
  const sst = `${X}<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${strings.length}" uniqueCount="${strings.length}">${strings.map((s) => `<si><t>${esc(s)}</t></si>`).join("")}</sst>`;
  return zip([
    { name: "[Content_Types].xml", deflate: true, data: enc(`${X}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/></Types>`) },
    { name: "_rels/.rels", deflate: true, data: enc(`${X}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`) },
    { name: "xl/workbook.xml", deflate: true, data: enc(`${X}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>`) },
    { name: "xl/_rels/workbook.xml.rels", deflate: true, data: enc(`${X}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/></Relationships>`) },
    { name: "xl/worksheets/sheet1.xml", deflate: true, data: enc(sheet) },
    { name: "xl/sharedStrings.xml", deflate: true, data: enc(sst) },
  ]);
}
