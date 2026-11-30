/**
 * dashboard.ts - Dashboard view KPI computation (pure, no DOM, unit-tested directly).
 * The rendering (stat cards, Chart.js visualizations) resides in src/components/dashboard-view.tsx (React).
 *
 * Kept as a separate plain .ts module (rather than folded into dashboard-view.tsx) so the test
 * suite can still import computeDashboardStats through plain test runners: Node's built-in
 * TypeScript support strips .ts but does not execute JSX.
 */
import { getFiscalYear, getQuarterNumber, getActiveSalaryRate, getActiveSalaryOvertimeRate } from "./state/state.ts";
import { isActivityInPeriod } from "./state/date-helpers.ts";
import { getRoomsTariffTotal } from "./utils/utils.ts";

// Pure KPI computation (no DOM) so it can be unit tested directly.
function computeDashboardStats(activities: any[], selectedYear: string, selectedQuarters: number[], reconciliationResults: any[]) {
  let totalRevenue = 0;
  let totalInternalFree = 0;
  let filledCount = 0;

  activities.forEach(act => {
    if (act.deleted) return;
    const isFilled = act.name.trim() !== "";
    if (!isFilled) return;

    // Period filter
    const actYear = getFiscalYear(act.date_start);
    const actQuarter = getQuarterNumber(act.date_start);
    if (actYear !== selectedYear || actQuarter === null || !selectedQuarters.includes(actQuarter)) {
      return;
    }

    filledCount++;

    // Revenue sum for this activity
    const activityRevenue = act.distributions.reduce((sum: number, dist: any) => sum + dist.amount, 0);
    totalRevenue += activityRevenue;

    // Internal free valuation: client is internal
    if (act.client_type === "interne") {
      totalInternalFree += getRoomsTariffTotal(act);
    }
  });

  // Reconciliation Rate
  let reconciliationRate = 0;
  if (reconciliationResults.length > 0) {
    const validCount = reconciliationResults.filter(r => r.status === "valid").length;
    // Rate is valid divided by total matched records in ledger/application
    // Let's filter records that are relevant (exclude ledger-only missing entries)
    const appRecordsCount = reconciliationResults.filter(r => r.status !== "unentered").length;
    if (appRecordsCount > 0) {
      reconciliationRate = Math.round((validCount / appRecordsCount) * 100);
    }
  }

  return { totalRevenue, totalInternalFree, filledCount, reconciliationRate };
}

function computeEmployeeStats(
  employeeId: string,
  activities: any[],
  selectedYear: string,
  selectedQuarters: number[],
  salariesList: any[]
) {
  let totalNormalHours = 0;
  let totalOvertimeHours = 0;
  let totalAmount = 0;

  const quarterDetails: Record<number, { normalHours: number; overtimeHours: number; amount: number }> = {
    1: { normalHours: 0, overtimeHours: 0, amount: 0 },
    2: { normalHours: 0, overtimeHours: 0, amount: 0 },
    3: { normalHours: 0, overtimeHours: 0, amount: 0 },
    4: { normalHours: 0, overtimeHours: 0, amount: 0 }
  };

  const activityMap: Record<
    string,
    { id: string; name: string; date: string; normalHours: number; overtimeHours: number; amount: number }
  > = {};

  const selectedSalary = salariesList.find(s => s.id === employeeId);

  activities.forEach(act => {
    if (act.deleted) return;
    const isFilled = act.name.trim() !== "";
    if (!isFilled) return;

    // Period filter
    const actYear = getFiscalYear(act.date_start);
    const actQuarter = getQuarterNumber(act.date_start);
    if (actYear !== selectedYear || actQuarter === null) {
      return;
    }

    const reservations = act.reservations || [];
    reservations.forEach((r: any) => {
      (r.staff || []).forEach((s: any) => {
        if (s.salary_id === employeeId) {
          const count = s.count !== undefined ? s.count : 1;
          const normalHrs = (s.hours || 0) * count;
          const overtimeHrs = (s.overtime_hours || 0) * count;

          let rate = 0;
          let overtimeRate = 0;
          if (s.tarif_id === "__custom__") {
            rate = s.custom_rate || 0;
            overtimeRate = s.custom_overtime_rate || 0;
          } else {
            rate = selectedSalary ? getActiveSalaryRate(selectedSalary, act.date_start, s.tarif_id) : 0;
            overtimeRate = selectedSalary ? getActiveSalaryOvertimeRate(selectedSalary, act.date_start, s.tarif_id) : 0;
          }

          const normalCost = rate * normalHrs;
          const overtimeCost = overtimeRate * overtimeHrs;
          const totalCost = normalCost + overtimeCost;

          // Add to quarterDetails
          if (quarterDetails[actQuarter]) {
            quarterDetails[actQuarter].normalHours += normalHrs;
            quarterDetails[actQuarter].overtimeHours += overtimeHrs;
            quarterDetails[actQuarter].amount += totalCost;
          }

          // If the quarter is in selectedQuarters, add to totals and contributing activities
          if (selectedQuarters.includes(actQuarter)) {
            totalNormalHours += normalHrs;
            totalOvertimeHours += overtimeHrs;
            totalAmount += totalCost;

            if (!activityMap[act.id]) {
              activityMap[act.id] = {
                id: act.id,
                name: act.name,
                date: act.date_start,
                normalHours: 0,
                overtimeHours: 0,
                amount: 0
              };
            }
            activityMap[act.id].normalHours += normalHrs;
            activityMap[act.id].overtimeHours += overtimeHrs;
            activityMap[act.id].amount += totalCost;
          }
        }
      });
    });
  });

  const contributingActivities = Object.values(activityMap).sort((a, b) => b.date.localeCompare(a.date));

  return {
    totalNormalHours,
    totalOvertimeHours,
    totalAmount,
    quarterDetails,
    contributingActivities
  };
}

function computeJobsYearlyHours(activities: any[], selectedYear: string, salariesList: any[]) {
  const jobHoursMap: Record<string, { jobId: string; jobName: string; normalHours: number; overtimeHours: number; totalHours: number }> =
    {};

  salariesList.forEach((s: any) => {
    jobHoursMap[s.id] = {
      jobId: s.id,
      jobName: s.job,
      normalHours: 0,
      overtimeHours: 0,
      totalHours: 0
    };
  });

  activities.forEach(act => {
    if (act.deleted) return;
    const isFilled = act.name.trim() !== "";
    if (!isFilled) return;

    const actYear = getFiscalYear(act.date_start);
    if (actYear !== selectedYear) return;

    const reservations = act.reservations || [];
    reservations.forEach((r: any) => {
      (r.staff || []).forEach((s: any) => {
        const jobId = s.salary_id;
        if (!jobId) return;

        const count = s.count !== undefined ? s.count : 1;
        const normalHrs = (s.hours || 0) * count;
        const overtimeHrs = (s.overtime_hours || 0) * count;
        const combined = normalHrs + overtimeHrs;

        if (jobHoursMap[jobId]) {
          jobHoursMap[jobId].normalHours += normalHrs;
          jobHoursMap[jobId].overtimeHours += overtimeHrs;
          jobHoursMap[jobId].totalHours += combined;
        } else {
          const fallbackJobName = salariesList.find((sal: any) => sal.id === jobId)?.job || jobId;
          jobHoursMap[jobId] = {
            jobId,
            jobName: fallbackJobName,
            normalHours: normalHrs,
            overtimeHours: overtimeHrs,
            totalHours: combined
          };
        }
      });
    });
  });

  return Object.values(jobHoursMap).sort((a, b) => {
    if (b.totalHours !== a.totalHours) {
      return b.totalHours - a.totalHours;
    }
    return a.jobName.localeCompare(b.jobName);
  });
}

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

export { computeDashboardStats, computeEmployeeStats, computeJobsYearlyHours, computeAttentionCounts, formatPeriodLabel };
