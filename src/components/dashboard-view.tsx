/**
 * dashboard-view.tsx - The management dashboard: filters, KPIs, charts and tables.
 *
 * Every figure comes from services/dashboard-insights.ts (pure, unit-tested), which documents how
 * hours, evening and billing statuses are defined; this file only lays them out and wires the
 * interactions:
 *   - the filter bar applies to everything except "À traiter" (the top bar's period), the
 *     "À facturer" list (every period) and the staff tables at the bottom (their note says so);
 *   - clicking a month, room or department bar, or a row of the "Analyse" table, sets that filter;
 *   - KPI cards and "À traiter" items open the matching filtered list;
 *   - "À facturer" rows open the activity.
 *
 * Fully reactive via useAppState(): any appState change re-renders, and useChart() redraws.
 */
import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { Chart, type ChartConfiguration } from "chart.js/auto";
import { useAppState } from "../state/state.ts";
import { formatDateStrLocal, getFiscalYearRange } from "../state/date-helpers.ts";
import { getActivities } from "../state/activities-repository.ts";
import { formatCurrency, getRoomsTariffTotal } from "../utils/utils.ts";
import { setCurrentView } from "../state/view-state.ts";
import { saveUiState } from "../state/ui-state.ts";
import { canAccessView } from "../state/permissions.ts";
import { computeActivityFinancials } from "../activities-dom/financial-summary.ts";
import { openActivityDrawer } from "../activities-dom/financials.ts";
import { computeAttentionCounts, computeEmployeeStats, computeJobsYearlyHours } from "../dashboard.ts";
import { reconciliationState } from "../services/reconciliation.ts";
import {
  activityRevenue,
  analyzeActivities,
  billedStaffHours,
  compareMonths,
  computeDashboardSummary,
  listToBill,
  periodMonths,
  previousYearPeriod,
  roomOccupancy,
  staffHoursByJob,
  DEFAULT_EVENING_START,
  EVENING_START_PREF_KEY,
  NO_CATEGORY_KEY,
  NO_DEPARTMENT_KEY,
  NO_ROOM_KEY,
  type AnalysisGroup,
  type DashboardPeriod,
  type MomentFilter
} from "../services/dashboard-insights.ts";

// --- Filters and preferences -----------------------------------------------------------------

const RANGE = "range";

interface ViewFilters {
  /** "" for the top bar's quarters, "YYYY-MM" for one month, or RANGE for from/to. */
  month: string;
  from: string;
  to: string;
  moment: MomentFilter;
  department: string;
  category: string;
  room: string;
}

const EMPTY_FILTERS: ViewFilters = { month: "", from: "", to: "", moment: "all", department: "", category: "", room: "" };
const FILTERS_KEY = "outil_marie_dashboard_filters";
const EVENING_OPTIONS = ["16:00", "17:00", "18:00", "19:00"];

function loadFilters(): ViewFilters {
  try {
    const saved = JSON.parse(localStorage.getItem(FILTERS_KEY) || "{}");
    const text = (key: keyof ViewFilters) => (typeof saved[key] === "string" ? saved[key] : "");
    return {
      month: text("month"),
      from: text("from"),
      to: text("to"),
      moment: saved.moment === "day" || saved.moment === "evening" ? saved.moment : "all",
      department: text("department"),
      category: text("category"),
      room: text("room")
    };
  } catch {
    return EMPTY_FILTERS;
  }
}

function writePref(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Private browsing or full storage: the choice simply is not remembered.
  }
}

function loadEveningStart(): string {
  try {
    const value = localStorage.getItem(EVENING_START_PREF_KEY);
    return value && EVENING_OPTIONS.includes(value) ? value : DEFAULT_EVENING_START;
  } catch {
    return DEFAULT_EVENING_START;
  }
}

// --- Navigation helpers ----------------------------------------------------------------------

// Opens the activity log with only the given filters applied. ActivitiesView reads its filters from
// the saved UI state when it mounts, so presetting that slice before switching views is enough.
function openActivities(filters: { statuses?: string[]; clientTypes?: string[] } = {}) {
  try {
    const raw = localStorage.getItem("outil_marie_ui_state");
    const existing = raw ? JSON.parse(raw) : {};
    localStorage.setItem(
      "outil_marie_ui_state",
      JSON.stringify({
        ...existing,
        activities: {
          ...(existing.activities || {}),
          search: "",
          filterSalles: [],
          filterClientTypes: filters.clientTypes || [],
          filterStatuses: filters.statuses || [],
          page: 1
        }
      })
    );
  } catch {
    // Storage unavailable: still navigate, just without the preset filter.
  }
  setCurrentView("activities");
}

function openReconciliation(filter: string) {
  reconciliationState.filter = filter;
  reconciliationState.page = 1;
  saveUiState();
  setCurrentView("validation");
}

function scrollToId(id: string) {
  document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
}

// --- Formatting ------------------------------------------------------------------------------

const MONTHS_SHORT = ["janv.", "févr.", "mars", "avr.", "mai", "juin", "juil.", "août", "sept.", "oct.", "nov.", "déc."];
const hoursFormat = new Intl.NumberFormat("fr-CA", { maximumFractionDigits: 1 });
const compactMoney = new Intl.NumberFormat("fr-CA", { style: "currency", currency: "CAD", maximumFractionDigits: 0 });

const formatHours = (h: number) => `${hoursFormat.format(h)} h`;
const plural = (n: number, one: string, many: string) => `${n} ${n > 1 ? many : one}`;

function monthLabel(month: string): string {
  const [y, m] = month.split("-").map(Number);
  return m >= 1 && m <= 12 ? `${MONTHS_SHORT[m - 1]} ${y}` : month;
}

// "2026-2027" for a whole year, "2026-2027, T1 et T2" otherwise.
function formatPeriodLabel(year: string, quarters: number[]): string {
  const names = [...quarters].sort().map(q => `T${q}`);
  if (names.length === 4) return year;
  if (names.length === 0) return `${year}, aucun trimestre`;
  return `${year}, ${names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} et ${names[names.length - 1]}`}`;
}

function formatDay(dateStr: string): string {
  const [y, m, d] = dateStr.split("-").map(Number);
  return y && m && d ? `${d === 1 ? "1er" : d} ${MONTHS_SHORT[m - 1]} ${y}` : dateStr;
}

function rangeLabel(from: string, to: string): string {
  if (from && to) return `du ${formatDay(from)} au ${formatDay(to)}`;
  if (from) return `depuis le ${formatDay(from)}`;
  return to ? `jusqu'au ${formatDay(to)}` : "toutes les dates";
}

// Long names are cut on the axis; the tables show them in full.
function shortLabel(label: string) {
  const max = window.innerWidth < 640 ? 18 : 32;
  return label.length > max ? `${label.slice(0, max - 1)}…` : label;
}

// --- Charts ----------------------------------------------------------------------------------

Chart.defaults.font.family = '"Inter Tight Variable", ui-sans-serif, system-ui, sans-serif';
Chart.defaults.font.size = 12;

// Chart colours from the design system: indigo for money already in, lighter tints for what is
// still to come, slate for last year.
const PALETTE = {
  light: {
    billed: "#533afd",
    confirmed: "#9d8cff",
    pending: "#d6d9fc",
    previous: "#64748d",
    day: "#7f71e6",
    evening: "#182659",
    unbilled: "#b9b9f9",
    text: "#64748d",
    grid: "#e5edf5"
  },
  dark: {
    billed: "#8b9dff",
    confirmed: "#5a48e0",
    pending: "#3d3f8f",
    previous: "#a9b8cc",
    day: "#5a48e0",
    evening: "#b9b9f9",
    unbilled: "#3d3f8f",
    text: "#8fa3bf",
    grid: "#1c2d45"
  }
};
type Palette = typeof PALETTE.light;

// Creates a Chart.js instance on `canvasRef` from `buildConfig()` and destroys it on the next
// render/unmount. No dependency array on purpose: every appState or filter change redraws.
function useChart(canvasRef: RefObject<HTMLCanvasElement | null>, buildConfig: () => ChartConfiguration) {
  useEffect(() => {
    const ctx = canvasRef.current?.getContext("2d");
    if (!ctx) return;
    const chart = new Chart(ctx, buildConfig());
    return () => chart.destroy();
  });
}

function pickHandlers(onPick?: (index: number) => void) {
  if (!onPick) return {};
  return {
    onClick: (_e: unknown, elements: { index: number }[]) => elements[0] && onPick(elements[0].index),
    onHover: (e: any, elements: unknown[]) => {
      if (e?.native?.target) e.native.target.style.cursor = elements.length ? "pointer" : "default";
    }
  };
}

function horizontalBarOptions(p: Palette, stacked: boolean, formatValue: (v: number) => string, formatTick: (v: number) => string, onPick?: (index: number) => void) {
  return {
    indexAxis: "y" as const,
    responsive: true,
    maintainAspectRatio: false,
    ...pickHandlers(onPick),
    plugins: {
      legend: { display: stacked, position: "bottom" as const, align: "start" as const, labels: { color: p.text, boxWidth: 10, boxHeight: 10 } },
      tooltip: { callbacks: { label: (c: any) => `${c.dataset.label ? `${c.dataset.label} : ` : ""}${formatValue(c.parsed.x)}` } }
    },
    scales: {
      x: { stacked, grid: { color: p.grid }, border: { display: false }, ticks: { color: p.text, maxTicksLimit: 6, callback: (v: string | number) => formatTick(Number(v)) } },
      y: { stacked, grid: { display: false }, border: { color: p.grid }, ticks: { color: p.text, autoSkip: false } }
    }
  };
}

// Horizontal charts grow with their row count so long labels never get squeezed.
function barHeight(rows: number) {
  return Math.max(200, rows * 34 + 60);
}

// --- Small building blocks -------------------------------------------------------------------

function SelectField({ id, label, value, onChange, children }: { id: string; label: string; value: string; onChange: (value: string) => void; children: ReactNode }) {
  return (
    <div className="dash-field">
      <label className="dash-field-label" htmlFor={id}>
        {label}
      </label>
      <select id={id} className="dash-select" value={value} onChange={e => onChange(e.target.value)}>
        {children}
      </select>
    </div>
  );
}

function Panel({ id, title, subtitle, actions, children }: { id: string; title: string; subtitle?: string; actions?: ReactNode; children: ReactNode }) {
  return (
    <section id={id} className="chart-card dash-panel" aria-labelledby={`${id}-title`}>
      <div className="chart-header">
        <div>
          <h2 id={`${id}-title`} className="chart-title">
            {title}
          </h2>
          {subtitle && <p className="dash-panel-subtitle">{subtitle}</p>}
        </div>
        {actions}
      </div>
      {children}
    </section>
  );
}

function Segmented<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: { value: T; label: string }[]; onChange: (v: T) => void }) {
  return (
    <div className="dash-segmented" role="group" aria-label={label}>
      {options.map(o => (
        <button key={o.value} type="button" className="dash-segment" aria-pressed={value === o.value} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

function EmptyChart({ children }: { children: ReactNode }) {
  return <div className="chart-empty">{children}</div>;
}

// A KPI card is a button only when the viewer may open what is behind it.
function Kpi({ label, value, desc, link, onClick }: { label: string; value: string; desc: ReactNode; link?: string; onClick?: () => void }) {
  const body = (
    <>
      <span className="stat-label">{label}</span>
      <span className="stat-value">{value}</span>
      <span className="stat-desc">{desc}</span>
      {onClick && link && <span className="stat-link">{link}</span>}
    </>
  );
  return onClick ? (
    <button type="button" className="stat-card stat-card-link" onClick={onClick}>
      {body}
    </button>
  ) : (
    <div className="stat-card">{body}</div>
  );
}

const GROUP_LABELS: Record<AnalysisGroup, string> = { month: "Mois", department: "Département", category: "Catégorie de client" };

// --- The view --------------------------------------------------------------------------------

export function DashboardView() {
  const state = useAppState();
  const year = state.selected_year;
  const quarters = state.selected_quarters;
  const salaries = state.settings.salaries || [];
  const rooms: any[] = state.settings.rooms || [];
  const p = state.settings.theme === "dark" ? PALETTE.dark : PALETTE.light;
  const canOpenActivities = canAccessView("activities");
  const canOpenReconciliation = canAccessView("validation");

  const [filters, setFiltersState] = useState<ViewFilters>(loadFilters);
  const [eveningStart, setEveningStart] = useState(loadEveningStart);
  const [groupBy, setGroupBy] = useState<AnalysisGroup>("month");
  const [departmentMetric, setDepartmentMetric] = useState<"money" | "hours">("money");
  const [selectedEmployeeId, setSelectedEmployeeId] = useState<string>(() => (salaries.length > 0 ? salaries[0].id : ""));

  const setFilters = (patch: Partial<ViewFilters>) => {
    const next = { ...filters, ...patch };
    setFiltersState(next);
    writePref(FILTERS_KEY, JSON.stringify(next));
  };

  // --- Period ---
  const quartersPeriod: DashboardPeriod = { mode: "quarters", fiscalYear: year, quarters };
  const months = periodMonths(quartersPeriod);
  const isRange = filters.month === RANGE;
  // A saved month outside the current period (the year or quarters changed) no longer applies.
  const month = isRange || months.includes(filters.month) ? filters.month : "";
  const rangePeriod: DashboardPeriod = { mode: "range", from: filters.from, to: filters.to };
  const period: DashboardPeriod = isRange ? rangePeriod : month ? { mode: "month", month } : quartersPeriod;
  const quartersLabel = formatPeriodLabel(year, quarters);
  const scope = isRange ? rangeLabel(filters.from, filters.to) : month ? monthLabel(month) : quartersLabel;

  // --- Figures ---
  // What was entered as billing lines, else the calculated price. One calculation per activity per
  // render: several figures ask for it.
  const revenueCache = new Map<any, number>();
  const revenue = (act: any): number => {
    let value = revenueCache.get(act);
    if (value === undefined) {
      value = activityRevenue(act) || computeActivityFinancials(act).subtotal;
      revenueCache.set(act, value);
    }
    return value;
  };
  const summaryFor = (forPeriod: DashboardPeriod) =>
    computeDashboardSummary({
      activities: state.activities,
      rooms,
      revenue,
      filters: { period: forPeriod, moment: filters.moment, eveningStart, department: filters.department, category: filters.category, room: filters.room },
      roomValue: act => getRoomsTariffTotal(act)
    });

  const summary = summaryFor(period);
  // The monthly chart keeps every month of the period: it is what picks one.
  const chartPeriod = isRange ? rangePeriod : quartersPeriod;
  const monthly = compareMonths(month && !isRange ? summaryFor(chartPeriod) : summary, summaryFor(previousYearPeriod(chartPeriod)));
  const occupancy = roomOccupancy(summary.activities);
  const staff = staffHoursByJob(summary.activities).map(s => ({ ...s, job: salaries.find((sal: any) => sal.id === s.jobId)?.job || s.jobId }));
  const toBill = listToBill(state.activities, formatDateStrLocal(new Date()), revenue);
  const toBillTotal = toBill.reduce((sum, r) => sum + r.amount, 0);
  const analysis = analyzeActivities(summary.activities, groupBy);
  const { billed, to_bill: confirmed, unconfirmed } = summary.billing;
  const eveningShare = summary.totals.hours > 0 ? Math.round((summary.moments.evening.hours / summary.totals.hours) * 100) : 0;
  const internalCount = summary.activities.filter(f => f.act.client_type === "interne").length;
  const attention = computeAttentionCounts(state.activities, year, quarters, reconciliationState.results);
  const glImported = reconciliationState.results.length > 0;
  const billedHours = billedStaffHours(state.activities, year);
  const empStats = selectedEmployeeId ? computeEmployeeStats(selectedEmployeeId, getActivities(), year, quarters, salaries) : null;
  const jobYearlyStats = computeJobsYearlyHours(state.activities, year, salaries);

  // --- Labels and filter choices ---
  const roomLabel = (key: string) => (key === NO_ROOM_KEY ? "Autres lieux et sans salle" : key);
  const groupLabel = (key: string) => (groupBy === "month" ? monthLabel(key) : key === NO_DEPARTMENT_KEY ? "Sans département" : key === NO_CATEGORY_KEY ? "Non précisée" : key);
  const eveningLabel = eveningStart.replace(":00", " h");

  // Everything configured or found in the data, so a choice never vanishes when another filter empties it.
  const liveActivities = state.activities.filter((a: any) => !a.deleted && a.name && a.name.trim());
  const byName = (a: string, b: string) => a.localeCompare(b, "fr");
  const departmentNames: string[] = [...new Set<string>([...(state.settings.departments || []), ...liveActivities.map((a: any) => (a.department || "").trim())])].filter(Boolean).sort(byName);
  const categoryNames: string[] = [
    ...new Set<string>([...rooms.flatMap(r => (r.pricing_grids || []).flatMap((g: any) => (g.client_types || []).map((ct: any) => (ct.name || "").trim()))), "Interne", "Externe"])
  ]
    .filter(Boolean)
    .sort(byName);
  const roomNames: string[] = rooms.map(r => r.name).filter(Boolean);

  const activeFilterCount = [month, filters.moment !== "all", filters.department, filters.category, filters.room].filter(Boolean).length;
  const splitsRevenue = filters.moment !== "all" || Boolean(filters.room);
  const clientTypes = filters.category === "Interne" ? ["interne"] : filters.category === "Externe" ? ["externe"] : [];

  // --- Picking a filter from a chart or table: picking it again removes it ---
  const pickMonth = (key: string) => {
    if (key === month) return setFilters({ month: "" });
    if (months.includes(key)) return setFilters({ month: key });
    // A date range may cover another fiscal year, where the month list doesn't reach.
    const [y, m] = key.split("-").map(Number);
    setFilters({ month: RANGE, from: `${key}-01`, to: formatDateStrLocal(new Date(y, m, 0)) });
  };
  const pickField = (field: "department" | "category" | "room", key: string) => setFilters({ [field]: filters[field] === key ? "" : key });
  const pickGroup = (key: string) => (groupBy === "month" ? pickMonth(key) : pickField(groupBy, key));
  const pickPeriod = (value: string) => {
    const range = value === RANGE && !filters.from && !filters.to ? getFiscalYearRange(year) : null;
    setFilters(range ? { month: value, from: range.start, to: range.end } : { month: value });
  };

  // --- Charts ---
  const departmentValue = (d: { billed: number; confirmed: number; hours: number }) => (departmentMetric === "money" ? d.billed + d.confirmed : d.hours);
  // The 12 biggest departments for the chosen measure; departments at zero aren't drawn.
  const departments = analyzeActivities(summary.activities, "department")
    .rows.filter(d => departmentValue(d) > 0)
    .sort((a, b) => departmentValue(b) - departmentValue(a))
    .slice(0, 12);
  const departmentName = (key: string) => (key === NO_DEPARTMENT_KEY ? "Sans département" : key);
  const hasMonthlyData = monthly.some(m => m.total !== 0 || m.previous !== 0);
  const money = (v: number) => formatCurrency(v);
  const moneyTick = (v: number) => compactMoney.format(v);

  const monthlyRef = useRef<HTMLCanvasElement>(null);
  const roomsRef = useRef<HTMLCanvasElement>(null);
  const departmentsRef = useRef<HTMLCanvasElement>(null);
  const staffRef = useRef<HTMLCanvasElement>(null);

  useChart(
    monthlyRef,
    () =>
      ({
        type: "bar",
        data: {
          labels: monthly.map(m => monthLabel(m.key)),
          datasets: [
            { type: "line", label: "Année précédente", data: monthly.map(m => m.previous), borderColor: p.previous, backgroundColor: p.previous, borderWidth: 1.5, borderDash: [4, 4], pointRadius: 2, tension: 0.25, order: 0 },
            { label: "Facturé", data: monthly.map(m => m.billed), backgroundColor: p.billed, borderRadius: 2, stack: "rev", order: 1, maxBarThickness: 44 },
            { label: "Confirmé, à facturer", data: monthly.map(m => m.toBill), backgroundColor: p.confirmed, borderRadius: 2, stack: "rev", order: 1, maxBarThickness: 44 },
            { label: "Non confirmé", data: monthly.map(m => m.unconfirmed), backgroundColor: p.pending, borderRadius: 2, stack: "rev", order: 1, maxBarThickness: 44 }
          ]
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          ...pickHandlers(index => pickMonth(monthly[index].key)),
          plugins: {
            legend: { position: "bottom", align: "start", labels: { color: p.text, boxWidth: 10, boxHeight: 10 } },
            tooltip: { mode: "index", intersect: false, callbacks: { label: (c: any) => `${c.dataset.label} : ${formatCurrency(c.parsed.y)}` } }
          },
          scales: {
            x: { stacked: true, grid: { display: false }, border: { color: p.grid }, ticks: { color: p.text } },
            // The line has no stack of its own: only the bars pile up.
            y: { stacked: true, beginAtZero: true, grid: { color: p.grid }, border: { display: false }, ticks: { color: p.text, callback: (v: string | number) => moneyTick(Number(v)) } }
          }
        }
      }) as any
  );

  useChart(roomsRef, () => ({
    type: "bar",
    data: {
      labels: occupancy.map(r => shortLabel(roomLabel(r.key))),
      datasets: [
        { label: "Jour", data: occupancy.map(r => r.day), backgroundColor: p.day, borderRadius: 2, maxBarThickness: 22 },
        { label: `Soir (à partir de ${eveningLabel})`, data: occupancy.map(r => r.evening), backgroundColor: p.evening, borderRadius: 2, maxBarThickness: 22 }
      ]
    },
    options: horizontalBarOptions(p, true, formatHours, formatHours, index => pickField("room", occupancy[index].key)) as any
  }));

  useChart(departmentsRef, () => ({
    type: "bar",
    data: {
      labels: departments.map(d => shortLabel(departmentName(d.key))),
      datasets: [{ label: "", data: departments.map(departmentValue), backgroundColor: p.billed, borderRadius: 2, maxBarThickness: 22 }]
    },
    options: horizontalBarOptions(p, false, departmentMetric === "money" ? money : formatHours, departmentMetric === "money" ? moneyTick : formatHours, index =>
      pickField("department", departments[index].key)
    ) as any
  }));

  useChart(staffRef, () => ({
    type: "bar",
    data: {
      labels: staff.map(s => shortLabel(s.job)),
      datasets: [
        { label: "Facturées", data: staff.map(s => s.billed), backgroundColor: p.billed, borderRadius: 2, maxBarThickness: 22 },
        { label: "Non facturées", data: staff.map(s => s.unbilled), backgroundColor: p.unbilled, borderRadius: 2, maxBarThickness: 22 }
      ]
    },
    options: horizontalBarOptions(p, true, formatHours, formatHours) as any
  }));

  // --- "À traiter" ---
  const attentionItems = [
    { count: toBill.length, text: plural(toBill.length, "activité passée à facturer", "activités passées à facturer"), tone: "danger", onClick: () => scrollToId("dash-to-bill"), show: true },
    { count: attention.drafts, text: plural(attention.drafts, "brouillon à compléter", "brouillons à compléter"), tone: "danger", onClick: () => openActivities({ statuses: ["brouillon"] }), show: canOpenActivities },
    { count: attention.awaitingClient, text: plural(attention.awaitingClient, "soumission en attente du client", "soumissions en attente du client"), tone: "warning", onClick: () => openActivities({ statuses: ["soumise"] }), show: canOpenActivities },
    { count: attention.glDiff, text: plural(attention.glDiff, "écart de montant avec le GL", "écarts de montant avec le GL"), tone: "danger", onClick: () => openReconciliation("diff"), show: canOpenReconciliation },
    { count: attention.glUnlogged, text: plural(attention.glUnlogged, "saisie absente du GL", "saisies absentes du GL"), tone: "warning", onClick: () => openReconciliation("unlogged"), show: canOpenReconciliation },
    { count: attention.glUnentered, text: plural(attention.glUnentered, "écriture du GL non saisie", "écritures du GL non saisies"), tone: "info", onClick: () => openReconciliation("unentered"), show: canOpenReconciliation }
  ].filter(item => item.count > 0 && item.show);

  return (
    <div className="dashboard">
      <section className="dash-filters" aria-label="Filtres du tableau de bord">
        <SelectField id="dash-month" label="Période" value={month} onChange={pickPeriod}>
          <option value="">Toute la période</option>
          {months.map(m => (
            <option key={m} value={m}>
              {monthLabel(m)}
            </option>
          ))}
          <option value={RANGE}>Dates précises</option>
        </SelectField>
        {isRange && (
          <>
            <div className="dash-field">
              <label className="dash-field-label" htmlFor="dash-from">
                Du
              </label>
              <input id="dash-from" type="date" className="dash-select" value={filters.from} max={filters.to || undefined} onChange={e => setFilters({ from: e.target.value })} />
            </div>
            <div className="dash-field">
              <label className="dash-field-label" htmlFor="dash-to">
                Au
              </label>
              <input id="dash-to" type="date" className="dash-select" value={filters.to} min={filters.from || undefined} onChange={e => setFilters({ to: e.target.value })} />
            </div>
          </>
        )}
        <SelectField id="dash-category" label="Catégorie de client" value={filters.category} onChange={category => setFilters({ category })}>
          <option value="">Toutes</option>
          {categoryNames.map(c => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
          <option value={NO_CATEGORY_KEY}>Non précisée</option>
        </SelectField>
        <SelectField id="dash-department" label="Département" value={filters.department} onChange={department => setFilters({ department })}>
          <option value="">Tous les départements</option>
          {departmentNames.map(d => (
            <option key={d} value={d}>
              {d}
            </option>
          ))}
          <option value={NO_DEPARTMENT_KEY}>Sans département</option>
        </SelectField>
        <SelectField id="dash-room" label="Salle" value={filters.room} onChange={room => setFilters({ room })}>
          <option value="">Toutes les salles</option>
          {roomNames.map(r => (
            <option key={r} value={r}>
              {r}
            </option>
          ))}
          <option value={NO_ROOM_KEY}>Autres lieux et sans salle</option>
        </SelectField>
        <SelectField id="dash-moment" label="Moment" value={filters.moment} onChange={moment => setFilters({ moment: moment as MomentFilter })}>
          <option value="all">Jour et soir</option>
          <option value="day">Jour</option>
          <option value="evening">Soir</option>
        </SelectField>
        <SelectField
          id="dash-evening"
          label="Soir à partir de"
          value={eveningStart}
          onChange={value => {
            setEveningStart(value);
            writePref(EVENING_START_PREF_KEY, value);
          }}
        >
          {EVENING_OPTIONS.map(t => (
            <option key={t} value={t}>
              {t.replace(":00", " h")}
            </option>
          ))}
        </SelectField>
        {activeFilterCount > 0 && (
          <button type="button" className="btn btn-secondary dash-reset" onClick={() => setFilters(EMPTY_FILTERS)}>
            Réinitialiser les filtres ({activeFilterCount})
          </button>
        )}
        {splitsRevenue && <p className="dash-filters-note">Avec un filtre de salle ou de moment, les revenus et les heures du personnel d'une activité sont répartis selon ses heures de salle.</p>}
      </section>

      <div className="stats-grid dash-kpis">
        <Kpi
          label="Revenus facturés"
          value={formatCurrency(billed.revenue)}
          desc={`${plural(billed.activities, "activité facturée", "activités facturées")} · ${scope}`}
          link="Voir les activités facturées →"
          onClick={canOpenActivities ? () => openActivities({ statuses: ["facturee"], clientTypes }) : undefined}
        />
        <Kpi
          label="Revenus confirmés"
          value={formatCurrency(confirmed.revenue)}
          desc={
            <>
              Pas encore facturés · {scope}
              {unconfirmed.revenue > 0 && (
                <>
                  <br />+ {formatCurrency(unconfirmed.revenue)} non confirmés
                </>
              )}
            </>
          }
          link="Voir les activités confirmées →"
          onClick={canOpenActivities ? () => openActivities({ statuses: ["approuvee", "planifiee", "terminee"], clientTypes }) : undefined}
        />
        <Kpi
          label="À facturer"
          value={formatCurrency(toBillTotal)}
          desc={toBill.length === 0 ? "Aucune activité passée en attente de facturation" : `${plural(toBill.length, "activité passée", "activités passées")} sans facture · toutes périodes`}
          link="Voir la liste →"
          onClick={toBill.length > 0 ? () => scrollToId("dash-to-bill") : undefined}
        />
        <Kpi
          label="Heures de salle réservées"
          value={formatHours(summary.totals.hours)}
          desc={`${eveningShare} % en soirée · ${plural(summary.totals.activities, "activité", "activités")} · ${scope}`}
        />
        <Kpi
          label="Salles prêtées aux services internes"
          value={formatCurrency(summary.totals.internalFreeValue)}
          desc={`Valeur au tarif des salles, non facturée · ${plural(internalCount, "activité interne", "activités internes")}`}
          link="Voir les activités internes →"
          onClick={canOpenActivities ? () => openActivities({ clientTypes: ["interne"] }) : undefined}
        />
      </div>

      <section className="attention-card" aria-labelledby="attention-title">
        <div className="attention-header">
          <h2 id="attention-title" className="chart-title">
            À traiter
          </h2>
          <span className="stat-desc">{quartersLabel}</span>
        </div>
        {attentionItems.length === 0 && (glImported || !canOpenReconciliation) ? (
          <p className="attention-empty">Rien à traiter pour cette période.</p>
        ) : (
          <ul className="attention-list">
            {attentionItems.map(item => (
              <li key={item.text}>
                <button type="button" className={`attention-item attention-${item.tone}`} onClick={item.onClick}>
                  {item.text}
                  <span aria-hidden="true">→</span>
                </button>
              </li>
            ))}
            {!glImported && canOpenReconciliation && (
              <li>
                <button type="button" className="attention-item attention-muted" onClick={() => openReconciliation("all")}>
                  Importer le Grand Livre pour vérifier le rapprochement
                  <span aria-hidden="true">→</span>
                </button>
              </li>
            )}
          </ul>
        )}
      </section>

      <Panel
        id="dash-monthly"
        title={isRange ? "Revenus par mois" : `Revenus par mois · ${year}`}
        subtitle="Facturé, confirmé et non confirmé, comparés aux revenus facturés et confirmés des mêmes mois de l'année précédente. Cliquez sur un mois pour filtrer le tableau de bord."
      >
        {hasMonthlyData ? (
          <div className="chart-container" style={{ height: 300 }}>
            <canvas ref={monthlyRef} aria-label="Revenus par mois" role="img" />
          </div>
        ) : (
          <EmptyChart>Aucun revenu pour cette période et ces filtres.</EmptyChart>
        )}
      </Panel>

      <div className="charts-grid dash-two">
        <Panel id="dash-rooms" title="Occupation des salles" subtitle={`Heures réservées, jour et soir · ${scope}. Cliquez sur une barre pour filtrer.`}>
          {occupancy.length > 0 ? (
            <div className="chart-container" style={{ height: barHeight(occupancy.length) }}>
              <canvas ref={roomsRef} aria-label="Heures réservées par salle" role="img" />
            </div>
          ) : (
            <EmptyChart>Aucune réservation de salle pour cette période et ces filtres.</EmptyChart>
          )}
        </Panel>

        <Panel
          id="dash-departments"
          title="Par département"
          subtitle={`${departmentMetric === "money" ? "Revenus facturés et confirmés" : "Heures de salle"} · ${scope}. Cliquez sur une barre pour filtrer.`}
          actions={
            <Segmented
              label="Mesure"
              value={departmentMetric}
              onChange={setDepartmentMetric}
              options={[
                { value: "money", label: "Revenus" },
                { value: "hours", label: "Heures" }
              ]}
            />
          }
        >
          {departments.length > 0 ? (
            <div className="chart-container" style={{ height: barHeight(departments.length) }}>
              <canvas ref={departmentsRef} aria-label="Indicateur par département" role="img" />
            </div>
          ) : (
            <EmptyChart>Rien à afficher par département pour cette période et ces filtres.</EmptyChart>
          )}
        </Panel>
      </div>

      <div className="charts-grid dash-two">
        <Panel id="dash-staff" title="Heures du personnel par emploi" subtitle={`Heures d'activités facturées et non facturées · ${scope}`}>
          {staff.length > 0 ? (
            <div className="chart-container" style={{ height: barHeight(staff.length) }}>
              <canvas ref={staffRef} aria-label="Heures du personnel par emploi" role="img" />
            </div>
          ) : (
            <EmptyChart>Aucune heure de personnel pour cette période et ces filtres.</EmptyChart>
          )}
        </Panel>

        <Panel id="dash-to-bill" title="À facturer" subtitle="Activités passées et confirmées, sans facture · toutes périodes, sans les filtres, plus anciennes d'abord">
          {toBill.length === 0 ? (
            <EmptyChart>Toutes les activités passées sont facturées.</EmptyChart>
          ) : (
            <div className="dash-table-wrap dash-table-scroll">
              <table className="dash-table">
                <thead>
                  <tr>
                    <th scope="col">Activité</th>
                    <th scope="col">Fin</th>
                    <th scope="col" className="text-right">
                      Montant
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {toBill.map(row => (
                    <tr key={row.id}>
                      <th scope="row">
                        {canOpenActivities ? (
                          <button type="button" className="dash-row-link" onClick={() => openActivityDrawer(row.id)}>
                            {row.name}
                          </button>
                        ) : (
                          row.name
                        )}
                        {row.client && <span className="dash-cell-sub">{row.client}</span>}
                      </th>
                      <td>
                        {formatDay(row.dateEnd)}
                        <span className={`dash-cell-sub${row.daysSince > 30 ? " dash-late" : ""}`}>il y a {plural(row.daysSince, "jour", "jours")}</span>
                      </td>
                      <td className="text-right">{formatCurrency(row.amount)}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr>
                    <td colSpan={2}>Total</td>
                    <td className="text-right">{formatCurrency(toBillTotal)}</td>
                  </tr>
                </tfoot>
              </table>
            </div>
          )}
        </Panel>
      </div>

      <Panel
        id="dash-analysis"
        title="Analyse"
        subtitle={`Activités, heures et revenus regroupés · ${scope}. Cliquez sur une ligne pour filtrer.`}
        actions={
          <Segmented
            label="Regrouper par"
            value={groupBy}
            onChange={setGroupBy}
            options={[
              { value: "month", label: "Mois" },
              { value: "department", label: "Département" },
              { value: "category", label: "Catégorie de client" }
            ]}
          />
        }
      >
        {analysis.rows.length === 0 ? (
          <EmptyChart>Aucune activité pour cette période et ces filtres.</EmptyChart>
        ) : (
          <div className="dash-table-wrap">
            <table className="dash-table dash-analysis-table">
              <thead>
                <tr>
                  <th scope="col">{GROUP_LABELS[groupBy]}</th>
                  {["Activités", "Heures de salle", "dont soir", "Heures personnel", "Facturé", "Confirmé", "Salles internes"].map(title => (
                    <th key={title} scope="col" className="text-right">
                      {title}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {analysis.rows.map(row => (
                  <tr key={row.key}>
                    <th scope="row">
                      <button type="button" className="dash-row-link" onClick={() => pickGroup(row.key)} title="Filtrer le tableau de bord sur cette ligne">
                        {groupLabel(row.key)}
                      </button>
                    </th>
                    <td className="text-right">{row.activities}</td>
                    <td className="text-right">{formatHours(row.hours)}</td>
                    <td className="text-right">{formatHours(row.eveningHours)}</td>
                    <td className="text-right">{formatHours(row.staffHours)}</td>
                    <td className="text-right">{formatCurrency(row.billed)}</td>
                    <td className="text-right">{formatCurrency(row.confirmed)}</td>
                    <td className="text-right">{formatCurrency(row.internalValue)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <td>Total</td>
                  <td className="text-right">{analysis.total.activities}</td>
                  <td className="text-right">{formatHours(analysis.total.hours)}</td>
                  <td className="text-right">{formatHours(analysis.total.eveningHours)}</td>
                  <td className="text-right">{formatHours(analysis.total.staffHours)}</td>
                  <td className="text-right">{formatCurrency(analysis.total.billed)}</td>
                  <td className="text-right">{formatCurrency(analysis.total.confirmed)}</td>
                  <td className="text-right">{formatCurrency(analysis.total.internalValue)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </Panel>

      <div className="dash-section-header">
        <h3 className="dash-section-title">Personnel</h3>
        <p className="dash-section-note">
          Selon l'année et les trimestres de la barre du haut ({state.selected_year}), sans les autres filtres.
        </p>
      </div>

      <section className="dash-card" aria-labelledby="dash-jobs-title">
        <div className="dash-card-header">
          <h3 className="dash-card-title" id="dash-jobs-title">
            Heures par type d'emploi, année financière {state.selected_year}
          </h3>
        </div>
        <div className="table-responsive">
          <table className="dash-table">
            <thead>
              <tr>
                <th scope="col">Type d'emploi</th>
                <th scope="col" className="text-right">
                  Heures normales
                </th>
                <th scope="col" className="text-right">
                  Heures supplémentaires
                </th>
                <th scope="col" className="text-right">
                  Total
                </th>
                <th scope="col" className="text-right">
                  Facturées
                </th>
                <th scope="col" className="text-right">
                  Non facturées
                </th>
              </tr>
            </thead>
            <tbody>
              {jobYearlyStats.length === 0 ? (
                <tr>
                  <td colSpan={6} className="dash-table-empty">
                    Aucun type d'emploi configuré ou aucune heure enregistrée.
                  </td>
                </tr>
              ) : (
                jobYearlyStats.map(stat => (
                  <tr key={stat.jobId}>
                    <th scope="row">{stat.jobName}</th>
                    <td className="text-right">{stat.normalHours.toFixed(1)} h</td>
                    <td className="text-right">{stat.overtimeHours.toFixed(1)} h</td>
                    <td className="text-right dash-strong">{stat.totalHours.toFixed(1)} h</td>
                    <td className="text-right">{(billedHours.get(stat.jobId) || 0).toFixed(1)} h</td>
                    <td className="text-right">{Math.max(0, stat.totalHours - (billedHours.get(stat.jobId) || 0)).toFixed(1)} h</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      <section className="dash-card" aria-labelledby="dash-employee-title">
        <div className="dash-card-header dash-card-header-wrap">
          <h3 className="dash-card-title" id="dash-employee-title">
            Facturation et temps par emploi
          </h3>
          <label className="sr-only" htmlFor="dashboard-employee-select">
            Emploi
          </label>
          <select id="dashboard-employee-select" className="dash-select" value={selectedEmployeeId} onChange={e => setSelectedEmployeeId(e.target.value)}>
            <option value="">Choisir un employé / emploi...</option>
            {salaries.map((s: any) => (
              <option key={s.id} value={s.id}>
                {s.job}
              </option>
            ))}
          </select>
        </div>

        {!selectedEmployeeId ? (
          <p className="dash-empty">Veuillez sélectionner un employé ou emploi pour afficher les statistiques correspondantes.</p>
        ) : empStats ? (
          <>
            <dl className="dash-figures" id="dash-employee-figures">
              <div className="dash-figure">
                <dt>Temps normal</dt>
                <dd>{empStats.totalNormalHours.toFixed(1)} h</dd>
              </div>
              <div className="dash-figure">
                <dt>Temps supplémentaire</dt>
                <dd>{empStats.totalOvertimeHours.toFixed(1)} h</dd>
              </div>
              <div className="dash-figure">
                <dt>Total facturé</dt>
                <dd>{formatCurrency(empStats.totalAmount)}</dd>
              </div>
            </dl>

            <div className="dash-employee-tables">
              <div>
                <h4 className="dash-subtitle">Répartition par trimestre</h4>
                <div className="table-responsive">
                  <table className="dash-table">
                    <thead>
                      <tr>
                        <th scope="col">Trimestre</th>
                        <th scope="col" className="text-right">
                          Heures normales
                        </th>
                        <th scope="col" className="text-right">
                          Heures sup.
                        </th>
                        <th scope="col" className="text-right">
                          Total facturé
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {state.selected_quarters.map((qNum: number) => {
                        const qData = empStats.quarterDetails[qNum] || { normalHours: 0, overtimeHours: 0, amount: 0 };
                        return (
                          <tr key={qNum}>
                            <th scope="row">Trimestre {qNum}</th>
                            <td className="text-right">{qData.normalHours.toFixed(1)} h</td>
                            <td className="text-right">{qData.overtimeHours.toFixed(1)} h</td>
                            <td className="text-right dash-strong">{formatCurrency(qData.amount)}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>

              <div>
                <h4 className="dash-subtitle">Détail des activités</h4>
                <div className="table-responsive dash-table-scroll">
                  <table className="dash-table">
                    <thead>
                      <tr>
                        <th scope="col">Date</th>
                        <th scope="col">Activité</th>
                        <th scope="col" className="text-right">
                          H. normales
                        </th>
                        <th scope="col" className="text-right">
                          H. sup.
                        </th>
                        <th scope="col" className="text-right">
                          Montant
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {empStats.contributingActivities.length === 0 ? (
                        <tr>
                          <td colSpan={5} className="dash-table-empty">
                            Aucune activité facturée dans cette période.
                          </td>
                        </tr>
                      ) : (
                        empStats.contributingActivities.map((act, index) => (
                          <tr key={act.id || index}>
                            <td>{act.date}</td>
                            <td className="dash-ellipsis" title={act.name}>
                              {act.name}
                            </td>
                            <td className="text-right">{act.normalHours.toFixed(1)} h</td>
                            <td className="text-right">{act.overtimeHours.toFixed(1)} h</td>
                            <td className="text-right dash-strong">{formatCurrency(act.amount)}</td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          </>
        ) : null}
      </section>
    </div>
  );
}
