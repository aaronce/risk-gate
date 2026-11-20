// Risk-on / risk-off vocabulary. The state-machine cores (regime.ts runGate, context.ts gateMachine) keep the backtest's internal
// names NORMAL / CORRECTION / RECOVERING so the golden-fixture parity tests stay untouched; everything that leaves the core (the panel)
// is mapped here, at the boundary.
//
//   NORMAL     -> RISK_ON
//   CORRECTION -> RISK_OFF
//   RECOVERING -> RISK_ON_STAGED   (half_lot = true after a 20-session TIME_RELEASE)

export type CoreState = "NORMAL" | "CORRECTION" | "RECOVERING";
export type RiskState = "RISK_ON" | "RISK_OFF" | "RISK_ON_STAGED";

const OLD_TO_NEW: Record<CoreState, RiskState> = { NORMAL: "RISK_ON", CORRECTION: "RISK_OFF", RECOVERING: "RISK_ON_STAGED" };

/** Core (or already-new) state to the new label; null for null/unknown input. Accepts both vocabularies. */
export function normalizeState(s: unknown): RiskState | null {
  if (s === "RISK_ON" || s === "RISK_OFF" || s === "RISK_ON_STAGED") return s;
  if (s === "NORMAL" || s === "CORRECTION" || s === "RECOVERING") return OLD_TO_NEW[s];
  return null;
}

export const toRiskState = (s: CoreState): RiskState => OLD_TO_NEW[s];
