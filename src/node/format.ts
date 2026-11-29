// Human-readable rendering of a panel for the CLI: one row per indicator (state, one key value, as-of), then the notes. Every indicator is
// shown separately; there is deliberately no combined line.
interface PanelLike {
  as_of?: string;
  computed_at?: string;
  indicators?: Record<string, { state?: string | null; value?: Record<string, any>; as_of?: string } | null>;
  notes?: string[];
}

const n = (x: unknown, dp = 2) => (typeof x === "number" && Number.isFinite(x) ? x.toFixed(dp) : "n/a");
const pct = (x: unknown, dp = 1) => (typeof x === "number" && Number.isFinite(x) ? `${(x * 100).toFixed(dp)}%` : "n/a");

/** One short "key value" string per indicator, from its own `value` object. */
export function keyValue(id: string, v: Record<string, any>): string {
  switch (id) {
    case "e3_trend":
    case "x100_trend":
      return `SPY ${n(v.spy_close)}, ${v.days_in_state ?? "?"}d in state${v.half_lot ? ", half lot" : ""}`;
    case "momentum":
      return `RSI14 ${n(v.rsi14, 1)}, ROC20 ${pct(v.roc20)}`;
    case "volatility":
      return `rv21 ${pct(v.rv21)}, A1 x${n(v.a1_mult)}, A2 x${n(v.a2_mult)}`;
    case "breadth":
      return `${v.above_sma50 ?? "?"}/${v.of ?? "?"} above SMA50, ${v.above_sma20 ?? "?"}/${v.of ?? "?"} above SMA20`;
    case "drawdown":
      return `${pct(v.drawdown_252d)} below 252d high`;
    case "vix_term":
      return `VIX ${n(v.vix)} / VIX3M ${n(v.vix3m)} = ${n(v.ratio, 3)}`;
    case "credit":
      return `BAA10Y ${n(v.baa10y)} (z ${n(v.z)}), HYG/IEF ${v.hyg_ief?.state ?? "n/a"}`;
    case "yield_30y":
      return `30y ${n(v.dgs30)}%, 20d chg ${n(v.change_20d)}, z ${n(v.z)}`;
    case "spy_flows":
      return `20d flow ${pct(v.flow_20d, 2)}, z ${n(v.z)}`;
    default:
      return Object.entries(v).slice(0, 3).map(([k, x]) => `${k} ${typeof x === "number" ? n(x) : String(x)}`).join(", ");
  }
}

export function formatPanel(p: PanelLike): string {
  const rows: string[][] = [["INDICATOR", "STATE", "KEY VALUE", "AS-OF"]];
  for (const [id, ind] of Object.entries(p.indicators ?? {})) {
    if (!ind) rows.push([id, "n/a", "(unavailable, see notes)", "-"]);
    else rows.push([id, ind.state === undefined ? "-" : (ind.state ?? "n/a"), ind.value ? keyValue(id, ind.value) : "-", ind.as_of ?? "-"]);
  }
  const w = rows[0].map((_, c) => Math.max(...rows.map((r) => r[c].length)));
  const line = (r: string[]) => r.map((cell, c) => cell.padEnd(w[c])).join("  ").trimEnd();
  const out = [`risk-gate panel as of ${p.as_of ?? "?"} (computed ${p.computed_at ?? "?"})`, "", line(rows[0]), w.map((x) => "-".repeat(x)).join("  "), ...rows.slice(1).map(line)];
  if (p.notes?.length) out.push("", "Notes:", ...p.notes.map((x) => `  - ${x}`));
  out.push("", "Each indicator is reported separately; there is no combined verdict. Informational only, not investment advice.");
  return out.join("\n");
}

export function formatHealth(h: Record<string, any>): string {
  const rec = (r: any) => (r ? `${r.outcome} ${r.reason} (${r.at})` : "none");
  return [
    `status             ${h.status ?? "ok"}`,
    `last computed      ${h.last_computed_date ?? "never"}${h.last_computed_at ? ` at ${h.last_computed_at}` : ""}`,
    `last run           ${rec(h.last_run)}`,
    `last skip          ${rec(h.last_skip)}`,
    `last error         ${rec(h.last_error)}`,
  ].join("\n");
}
