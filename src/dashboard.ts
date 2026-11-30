/**
 * dashboard.ts - Small dashboard helpers (pure, no DOM, unit-tested directly): the "À traiter"
 * counts and the period label. The indicators themselves live in dashboard-analytics.ts; the
 * rendering in src/components/dashboard-view.tsx.
 */
import { isActivityInPeriod } from "./state/date-helpers.ts";

// Counts behind the dashboard's "À traiter" strip. Each count matches exactly what the linked,
// filtered list shows (activity log filtered by state + period, reconciliation tab by status), so
// clicking an item never lands on a list of a different length.
function computeAttentionCounts(activities: any[], selectedYear: string, selectedQuarters: number[], reconciliationResults: any[]) {
  let drafts = 0;
  let awaitingClient = 0;

  activities.forEach(act => {
    if (act.deleted || !isActivityInPeriod(act, selectedYear, selectedQuarters)) return;
    if (act.state === "brouillon") drafts++;
    else if (act.state === "soumise") awaitingClient++;
  });

  const countStatus = (status: string) => reconciliationResults.filter(r => r.status === status).length;

  return {
    drafts,
    awaitingClient,
    glDiff: countStatus("diff"),
    glUnlogged: countStatus("unlogged"),
    glUnentered: countStatus("unentered")
  };
}

// Short label for the selected period, e.g. "Année 2025-2026" or "T1–T2 2025-2026".
function formatPeriodLabel(selectedYear: string, selectedQuarters: number[]): string {
  if (!selectedYear) return "Aucune période";
  const qs = [...selectedQuarters].sort((a, b) => a - b);
  if (qs.length === 0) return `Aucun trimestre · ${selectedYear}`;
  if (qs.length === 4) return `Année ${selectedYear}`;
  const contiguous = qs.every((q, i) => i === 0 || q === qs[i - 1] + 1);
  const quarters = contiguous && qs.length > 1 ? `T${qs[0]}–T${qs[qs.length - 1]}` : qs.map(q => `T${q}`).join(", ");
  return `${quarters} ${selectedYear}`;
}

export { computeAttentionCounts, formatPeriodLabel };
