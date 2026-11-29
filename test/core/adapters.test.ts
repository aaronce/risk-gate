import { fetchAlpacaCloses } from "../../src/adapters/alpaca.ts";
import { fetchFredSeries } from "../../src/adapters/fred.ts";
import { fetchOk } from "../../src/adapters/http.ts";
import { fetchSpyNavhist, parseNavhistXlsx, toIsoDate } from "../../src/adapters/ssga.ts";
import { fetchTreasury30y, parseTreasuryCsv, treasuryUrl } from "../../src/adapters/treasury.ts";
import { listZip, parseSharedStrings, parseSheetRows } from "../../src/adapters/xlsx.ts";
import { extrasFx, navhistRows, navhistXlsx, realFeeds } from "../helpers/feeds.ts";
import { buildNavhistXlsx } from "../helpers/xlsx.ts";
import { mockFetch } from "../helpers/mock-fetch.ts";

const cfg = { keyId: "test-key", secret: "test-secret" };
const feeds = realFeeds();
const mf = (o = {}) => mockFetch(feeds, o, navhistXlsx);

describe("Alpaca adapter", () => {
  it("paginates, sends the keys, adjustment=all and the daily timeframe, and returns ascending session dates", async () => {
    const log: string[] = [];
    const s = await fetchAlpacaCloses(mf({ pageSize: 700, log }), cfg, "SPY", "2016-01-01");
    expect(log.length).toBeGreaterThan(3); // 2,500+ bars / 700 per page
    expect(log[0]).toContain("/v2/stocks/SPY/bars?");
    expect(log[0]).toContain("adjustment=all");
    expect(log[0]).toContain("timeframe=1Day");
    expect(log[1]).toContain("page_token=700");
    expect(log[0]).not.toContain("feed="); // default: Alpaca's own, as in the reference implementation
    expect(s.date).toEqual(feeds.spy.date);
    expect(s.value).toEqual(feeds.spy.value);
  });

  it("passes the feed when configured", async () => {
    const log: string[] = [];
    await fetchAlpacaCloses(mf({ log }), { ...cfg, feed: "iex" }, "XLK", "2024-01-01");
    expect(log[0]).toContain("feed=iex");
  });

  it("rejects missing keys without calling out, and surfaces HTTP errors", async () => {
    const log: string[] = [];
    await expect(fetchAlpacaCloses(mf({ log }), { keyId: "", secret: "" }, "SPY", "2016-01-01")).rejects.toThrow(/not set/);
    expect(log).toEqual([]);
    await expect(fetchAlpacaCloses(mf(), { keyId: "wrong", secret: "x" }, "SPY", "2016-01-01")).rejects.toThrow(/HTTP 403/);
  });

  it("retries a transient 503 once, then gives up", async () => {
    let n = 0;
    const flaky = (async () => (++n === 1 ? new Response("busy", { status: 503 }) : Response.json({ bars: [{ t: "2025-01-02T05:00:00Z", c: 1 }], next_page_token: null }))) as unknown as typeof fetch;
    expect((await fetchAlpacaCloses(flaky, cfg, "SPY", "2025-01-01")).date).toEqual(["2025-01-02"]);
    expect(n).toBe(2);
    let m = 0;
    const dead = (async () => (++m, new Response("busy", { status: 503 }))) as unknown as typeof fetch;
    await expect(fetchAlpacaCloses(dead, cfg, "SPY", "2025-01-01")).rejects.toThrow(/HTTP 503/);
    expect(m).toBe(2);
  });

  it("an empty answer is an error, not an empty series", async () => {
    const empty = (async () => Response.json({ bars: null, next_page_token: null })) as unknown as typeof fetch;
    await expect(fetchAlpacaCloses(empty, cfg, "SPY", "2025-01-01")).rejects.toThrow(/no bars/);
  });

  it("a timeout becomes a short error naming the feed", async () => {
    await expect(fetchAlpacaCloses(mf({ hang: ["alpaca"] }), cfg, "SPY", "2016-01-01")).rejects.toThrow(/Alpaca SPY: timeout/);
    await expect(fetchOk(mf({ hang: ["x"] }), "https://example.test/x", {}, 5, "probe")).rejects.toThrow(/probe: timeout after 5 ms/);
  });
});

describe("FRED adapter", () => {
  it("reads fredgraph.csv, drops '.' rows and honours the start date", async () => {
    const f = (async () => new Response("observation_date,VIXCLS\n2020-01-02,12.5\n2020-01-03,.\n2020-01-06,13\n")) as unknown as typeof fetch;
    expect(await fetchFredSeries(f, "VIXCLS", "2020-01-01")).toEqual({ date: ["2020-01-02", "2020-01-06"], value: [12.5, 13] });
  });
  it("too few observations is an error", async () => {
    const f = (async () => new Response("observation_date,X\n2020-01-02,1\n")) as unknown as typeof fetch;
    await expect(fetchFredSeries(f, "BAA10Y", "2003-01-01", 504)).rejects.toThrow(/only 1 observations/);
  });
  it("HTTP errors fail with the series id", async () => {
    await expect(fetchFredSeries(mf({ fail: ["fred."] }), "VIXCLS", "2005-06-01")).rejects.toThrow(/FRED VIXCLS: HTTP 503/);
  });
});

describe("Treasury adapter", () => {
  const sample = '"Date","1 Mo","2 Yr","20 Yr","30 Yr"\n"11/19/2025",4.1,4.2,4.8,\n"11/18/2025",4.1,4.2,4.8,4.77\n"11/17/2025",4.1,4.2,4.8,4.75\n';
  it("parses MM/DD/YYYY, the 30 Yr column, skipping blanks, ascending", () => {
    expect(parseTreasuryCsv(sample)).toEqual({ date: ["2025-11-17", "2025-11-18"], value: [4.75, 4.77] });
  });
  it("fails clearly when the column is missing", () => {
    expect(() => parseTreasuryCsv('"Date","1 Mo"\n"11/18/2025",4')).toThrow(/no "Date" \/ "30 Yr" column/);
    expect(() => parseTreasuryCsv("")).toThrow(/empty/);
  });
  it("builds the documented URL and merges years", async () => {
    expect(treasuryUrl(2025)).toBe("https://home.treasury.gov/resource-center/data-chart-center/interest-rates/daily-treasury-rates.csv/2025/all?type=daily_treasury_yield_curve&field_tdr_date_value=2025&page&_format=csv");
    const log: string[] = [];
    const { series, errors } = await fetchTreasury30y(mf({ log }), 2025, 3);
    expect(log.length).toBe(3);
    expect(errors).toEqual([]);
    expect(series.date[0].startsWith("2023-")).toBe(true);
    expect(series.date.at(-1)).toBe("2025-12-31");
    expect([...series.date].sort()).toEqual(series.date);
  });
  it("one failed year is a partial result with an error; all failed is an error", async () => {
    const f = mf();
    const partial = (async (u: any, i: any) => (String(u).includes("/2024/all") ? new Response("x", { status: 503 }) : f(u, i))) as unknown as typeof fetch;
    const r = await fetchTreasury30y(partial, 2025, 3);
    expect(r.errors.length).toBe(1);
    expect(r.series.date.length).toBeGreaterThan(300);
    await expect(fetchTreasury30y(mf({ fail: ["treasury"] }), 2025, 2)).rejects.toThrow(/no data/);
  });
});

describe("State Street navhist xlsx (small in-Worker parser; synthetic workbook built by the test helper)", () => {
  it("parses the workbook: newest row first in the file, ascending out, values round-trip exactly", async () => {
    const n = await parseNavhistXlsx(navhistXlsx, 1500);
    expect(n.date.length).toBe(1500);
    expect([...n.date].sort()).toEqual(n.date);
    expect(n.date.at(-1)).toBe(extrasFx.navhist.date.at(-1));
    const last = navhistRows.slice(-1500);
    expect(n.date).toEqual(last.map((r: any) => r.date));
    expect(n.nav).toEqual(last.map((r: any) => r.nav));
    expect(n.shares).toEqual(last.map((r: any) => r.shares));
    expect(n.tna).toEqual(last.map((r: any) => r.tna));
  });

  it("can read the whole file and stops at the disclaimer block; non-numeric placeholder cells become NaN", async () => {
    const n = await parseNavhistXlsx(navhistXlsx, 99_999);
    expect(n.date.length).toBe(navhistRows.length);
    const blank = buildNavhistXlsx([...navhistRows.slice(-5), { date: "2000-01-03", nav: 100, shares: null, tna: null }]);
    const b = await parseNavhistXlsx(blank, 99);
    expect(b.date[0]).toBe("2000-01-03");
    expect(Number.isNaN(b.shares[0])).toBe(true);
    expect(b.date.length).toBe(6);
  });

  it("reads only a prefix of the sheet for a small request (the stream is cancelled early)", async () => {
    const n = await parseNavhistXlsx(navhistXlsx, 30);
    expect(n.date.length).toBe(30);
    expect(n.date.at(-1)).toBe(extrasFx.navhist.date.at(-1));
  });

  it("reads Excel serial-number dates and does not depend on the row order in the file", async () => {
    const shuffled = [...navhistRows.slice(-50)].reverse();
    const n = await parseNavhistXlsx(buildNavhistXlsx(shuffled, { serialDates: true }), 50);
    expect(n.date).toEqual(navhistRows.slice(-50).map((r: any) => r.date));
  });

  it("rejects non-xlsx input and a workbook without the expected header (layout change)", async () => {
    await expect(parseNavhistXlsx(new Uint8Array([1, 2, 3, 4]))).rejects.toThrow(/not a ZIP/);
    await expect(parseNavhistXlsx(new TextEncoder().encode("<html>blocked</html>".repeat(10)))).rejects.toThrow(/not a ZIP/);
    await expect(parseNavhistXlsx(buildNavhistXlsx(navhistRows.slice(-20), { noHeader: true }))).rejects.toThrow(/header row/);
    await expect(parseNavhistXlsx(buildNavhistXlsx(navhistRows.slice(-20), { header: ["Day", "NAV", "Shares", "Net assets"] }))).rejects.toThrow(/header row/);
  });

  it("a layout change nulls spy_flows only, through the fetch adapter", async () => {
    const f = mockFetch(feeds, {}, buildNavhistXlsx(navhistRows.slice(-20), { noHeader: true }));
    await expect(fetchSpyNavhist(f, 20)).rejects.toThrow(/header row/);
  });

  it("zip and xml helpers", () => {
    const names = listZip(navhistXlsx).map((e) => e.name);
    expect(names).toContain("xl/worksheets/sheet1.xml");
    expect(parseSharedStrings("<sst><si><t>a</t></si><si><r><t>b</t></r><r><t> c</t></r></si><si><t>z</t></si></sst>", 1)).toEqual(["a", "b c"]);
    const rows = parseSheetRows('<sheetData><row r="5"><c r="A5" t="s"><v>3</v></c><c r="B5" t="n"><v>1.5E2</v></c></row><row r="6"><c r="A6" t="inlineStr"><is><t>x&amp;y</t></is></c></row>');
    expect(rows[0].cells).toEqual([{ col: "A", t: "s", v: "3" }, { col: "B", t: "n", v: "1.5E2" }]);
    expect(rows[1].cells[0].v).toBe("x&y");
  });

  it("dates: d-Mon-yyyy strings and Excel serial numbers", () => {
    expect(toIsoDate("19-Nov-2026")).toBe("2026-11-19");
    expect(toIsoDate("1-Dec-2003")).toBe("2003-12-01");
    expect(toIsoDate(46345)).toBe("2026-11-19");
    expect(toIsoDate("Date")).toBeNull();
    expect(toIsoDate(null)).toBeNull();
  });
});
