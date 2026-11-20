// A deliberately small .xlsx reader, enough for State Street's navhist workbook and nothing else. No dependency: an .xlsx is a ZIP of XML
// parts; we read the central directory, inflate two parts with the platform's DecompressionStream("deflate-raw") (native, no CPU in JS),
// and pull cells out with string scans. The sheet is newest-first, so only a prefix of the sheet XML is inflated (`maxSheetBytes`): the
// stream is cancelled once enough rows are in hand, which keeps CPU and memory small.
//
// Supported: stored and deflate ZIP entries; shared-string (t="s"), inline-string and numeric cells. Not supported: ZIP64, encryption,
// multi-sheet navigation (the first worksheet part is used), dates stored as anything but a d-Mon-yyyy string or an Excel serial number.

export interface XlsxCell {
  col: string;
  row: number;
  /** string for text cells, number for numeric cells, null for empty cells */
  value: string | number | null;
}

const u16 = (b: Uint8Array, o: number) => b[o] | (b[o + 1] << 8);
const u32 = (b: Uint8Array, o: number) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;

interface ZipEntry {
  name: string;
  method: number;
  csize: number;
  usize: number;
  offset: number;
}

export function listZip(b: Uint8Array): ZipEntry[] {
  let e = b.length - 22;
  while (e >= 0 && u32(b, e) !== 0x06054b50) e--;
  if (e < 0) throw new Error("xlsx: not a ZIP file (no end-of-central-directory record)");
  const n = u16(b, e + 10);
  let p = u32(b, e + 16);
  const dec = new TextDecoder();
  const out: ZipEntry[] = [];
  for (let i = 0; i < n; i++) {
    if (u32(b, p) !== 0x02014b50) throw new Error("xlsx: corrupt ZIP central directory");
    const nameLen = u16(b, p + 28);
    const extraLen = u16(b, p + 30);
    const commentLen = u16(b, p + 32);
    out.push({ method: u16(b, p + 10), csize: u32(b, p + 20), usize: u32(b, p + 24), offset: u32(b, p + 42), name: dec.decode(b.subarray(p + 46, p + 46 + nameLen)) });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

/** Inflate raw deflate data, stopping early once `maxBytes` of output exist (the result may end mid-element). */
async function inflateRaw(data: Uint8Array, maxBytes: number): Promise<Uint8Array> {
  const ds = new DecompressionStream("deflate-raw");
  const writer = ds.writable.getWriter();
  void writer.write(data).then(() => writer.close()).catch(() => undefined);
  const reader = ds.readable.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (total < maxBytes) {
      const { value, done } = await reader.read();
      if (done) break;
      chunks.push(value);
      total += value.length;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  const out = new Uint8Array(Math.min(total, maxBytes));
  let o = 0;
  for (const c of chunks) {
    const take = Math.min(c.length, out.length - o);
    out.set(c.subarray(0, take), o);
    o += take;
    if (o >= out.length) break;
  }
  return out;
}

export async function readZipEntry(b: Uint8Array, entry: ZipEntry, maxBytes = Infinity): Promise<Uint8Array> {
  const o = entry.offset;
  if (u32(b, o) !== 0x04034b50) throw new Error(`xlsx: bad local header for ${entry.name}`);
  const start = o + 30 + u16(b, o + 26) + u16(b, o + 28);
  const raw = b.subarray(start, start + entry.csize);
  if (entry.method === 0) return raw.subarray(0, Math.min(raw.length, maxBytes));
  if (entry.method !== 8) throw new Error(`xlsx: unsupported compression method ${entry.method} for ${entry.name}`);
  return inflateRaw(raw, maxBytes);
}

const decodeXml = (s: string) =>
  s.replace(/&(amp|lt|gt|quot|apos|#\d+);/g, (_, g: string) => (g === "amp" ? "&" : g === "lt" ? "<" : g === "gt" ? ">" : g === "quot" ? '"' : g === "apos" ? "'" : String.fromCharCode(Number(g.slice(1)))));

/** Text of the shared strings with index <= maxIndex (`<si>` entries; rich-text runs are concatenated). */
export function parseSharedStrings(xml: string, maxIndex: number): string[] {
  const out: string[] = [];
  let p = 0;
  while (out.length <= maxIndex) {
    const a = xml.indexOf("<si>", p);
    if (a < 0) break;
    const e = xml.indexOf("</si>", a);
    if (e < 0) break;
    const seg = xml.slice(a + 4, e);
    let text = "";
    const re = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g;
    for (let m = re.exec(seg); m; m = re.exec(seg)) text += decodeXml(m[1]);
    out.push(text);
    p = e + 5;
  }
  return out;
}

export interface SheetRow {
  row: number;
  cells: { col: string; t: string; v: string | null }[];
}

/** Rows in a (possibly truncated) worksheet XML; a trailing partial row is dropped. Cells keep their raw type and <v> text. */
export function parseSheetRows(xml: string): SheetRow[] {
  const rows: SheetRow[] = [];
  const rowRe = /<row r="(\d+)"[^>]*?(?:\/>|>([\s\S]*?)<\/row>)/g;
  for (let m = rowRe.exec(xml); m; m = rowRe.exec(xml)) {
    const cells: SheetRow["cells"] = [];
    const body = m[2] ?? "";
    const cellRe = /<c r="([A-Z]+)\d+"([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
    for (let c = cellRe.exec(body); c; c = cellRe.exec(body)) {
      const t = /\bt="([^"]*)"/.exec(c[2])?.[1] ?? "n";
      const inner = c[3] ?? "";
      let v: string | null = /<v>([\s\S]*?)<\/v>/.exec(inner)?.[1] ?? null;
      if (t === "inlineStr") v = [...inner.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((x) => decodeXml(x[1])).join("");
      cells.push({ col: c[1], t, v });
    }
    rows.push({ row: Number(m[1]), cells });
  }
  return rows;
}

/**
 * Read the first worksheet of an .xlsx as rows of cells, inflating at most `maxSheetBytes` of it. Shared strings are resolved for the cells
 * returned. Returns rows in sheet order.
 */
export async function readXlsxPrefix(bytes: Uint8Array, opts: { maxSheetBytes?: number } = {}): Promise<{ rows: { row: number; cells: XlsxCell[] }[]; truncated: boolean }> {
  const entries = listZip(bytes);
  const sheet = entries.find((e) => e.name === "xl/worksheets/sheet1.xml") ?? entries.find((e) => /^xl\/worksheets\/[^/]+\.xml$/.test(e.name));
  if (!sheet) throw new Error("xlsx: no worksheet part found");
  const max = opts.maxSheetBytes ?? 600_000;
  const sheetBytes = await readZipEntry(bytes, sheet, max);
  const truncated = sheetBytes.length >= max && sheet.usize > max;
  let xml = new TextDecoder().decode(sheetBytes);
  if (truncated) xml = xml.slice(0, xml.lastIndexOf("</row>") + 6); // drop the partial tail
  const raw = parseSheetRows(xml);
  let maxIdx = -1;
  for (const r of raw) for (const c of r.cells) if (c.t === "s" && c.v !== null) maxIdx = Math.max(maxIdx, Number(c.v));
  let strings: string[] = [];
  if (maxIdx >= 0) {
    const ss = entries.find((e) => e.name === "xl/sharedStrings.xml");
    if (!ss) throw new Error("xlsx: shared strings part missing");
    strings = parseSharedStrings(new TextDecoder().decode(await readZipEntry(bytes, ss)), maxIdx);
  }
  const rows = raw.map((r) => ({
    row: r.row,
    cells: r.cells.map((c): XlsxCell => ({
      col: c.col, row: r.row,
      value: c.v === null ? null : c.t === "s" ? (strings[Number(c.v)] ?? null) : c.t === "n" || c.t === "" ? Number(c.v) : c.v,
    })),
  }));
  return { rows, truncated };
}
