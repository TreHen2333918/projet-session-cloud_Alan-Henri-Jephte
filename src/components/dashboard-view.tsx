/**
 * dashboard-view.tsx - The management dashboard.
 *
 * One filter row (period: the top bar's quarters, one month or a date range; day or evening;
 * department; client category; room) scopes everything under it: the headline figures, billed and
 * unbilled hours, the day/evening split and the horizontal bar breakdowns (month, department,
 * client category, room, ledger account). Every breakdown has a table view with all three measures,
 * so the figures can be read without exporting to Excel. The figures come from
 * services/dashboard-insights.ts (pure, unit-tested), which documents how hours, evening slots and
 * billing statuses are defined.
 *
 * The bars are also filters: clicking a month, department, category or room scopes the dashboard to
 * it. "À traiter" and "À facturer" link to the work behind the numbers; "À facturer" spans every
 * period, so unbilled work from a past quarter is never hidden by a filter.
 *
 * The staff-hours tables at the bottom keep their own scope (the top bar's year and quarters) and
 * say so. Fully reactive via useAppState(): any change anywhere in the app re-renders it.
 *
 * The charts used to be Chart.js canvases (vertical bars and a doughnut); the client asked for
 * horizontal bars, which are plain HTML here: readable text, crisp at any size, keyboard reachable,
 * and themed by the same CSS tokens as the rest of the app.
 */
import { useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { useAppState } from "../state/state.ts";
import { formatDateStrLocal, getFiscalYearRange } from "../state/date-helpers.ts";
import { getActivities } from "../state/activities-repository.ts";
import { formatCurrency, getRoomsTariffTotal } from "../utils/utils.ts";
import { setCurrentView } from "../state/view-state.ts";
import { saveUiState } from "../state/ui-state.ts";
import { canAccessView } from "../state/permissions.ts";
import { computeActivityFinancials } from "../activities-dom/financial-summary.ts";
import { openActivityDrawer } from "../activities-dom/financials.ts";
import { computeAttentionCounts, computeDashboardStats, computeEmployeeStats, computeJobsYearlyHours } from "../dashboard.ts";
import { reconciliationState } from "../services/reconciliation.ts";
import {
  activityRevenue,
  billedStaffHours,
  compareMonths,
  computeDashboardSummary,
  foldAccounts,
  listToBill,
  periodMonths,
  previousYearPeriod,
  rankRows,
  DEFAULT_EVENING_START,
  EVENING_START_PREF_KEY,
  NO_CATEGORY_KEY,
  NO_DEPARTMENT_KEY,
  NO_ROOM_KEY,
  OTHER_ACCOUNTS_KEY,
  type BillingStatus,
  type BreakdownRow,
  type DashboardMetric,
  type DashboardPeriod,
  type Measures,
  type MonthRevenue,
  type MomentFilter
} from "../services/dashboard-insights.ts";

// ---------------------------------------------------------------------------
// Filters and preferences
// ---------------------------------------------------------------------------

type PeriodMode = "quarters" | "month" | "range";

interface ViewFilters {
  periodMode: PeriodMode;
  month: string;
  from: string;
  to: string;
  moment: MomentFilter;
  department: string;
  category: string;
  room: string;
}

const DEFAULT_FILTERS: ViewFilters = { periodMode: "quarters", month: "", from: "", to: "", moment: "all", department: "", category: "", room: "" };

// Kept while the app is open, so leaving the dashboard and coming back keeps the same view.
let sessionFilters: ViewFilters = { ...DEFAULT_FILTERS };

const METRIC_KEY = "outil_marie_dashboard_metric";
const EVENING_OPTIONS = ["16:00", "17:00", "18:00", "19:00"];

function readPref<T extends string>(key: string, allowed: readonly T[], fallback: T): T {
  try {
    const value = localStorage.getItem(key) as T | null;
    return value && allowed.includes(value) ? value : fallback;
  } catch {
    return fallback;
  }
}

function writePref(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Private browsing or full storage: the choice simply is not remembered.
  }
}

// ---------------------------------------------------------------------------
// Navigation
// ---------------------------------------------------------------------------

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

// ---------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------

const MONTHS_FR = ["janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre", "novembre", "décembre"];
const hoursFormat = new Intl.NumberFormat("fr-CA", { maximumFractionDigits: 1 });
const moneyShort = new Intl.NumberFormat("fr-CA", { style: "currency", currency: "CAD", maximumFractionDigits: 0 });

const formatHours = (h: number) => `${hoursFormat.format(h)} h`;
const plural = (n: number, one: string, many: string) => `${n} ${n > 1 ? many : one}`;
const formatActivities = (n: number) => plural(n, "activité", "activités");

function formatMetric(value: number, metric: DashboardMetric): string {
  if (metric === "hours") return formatHours(value);
  if (metric === "revenue") return moneyShort.format(value);
  return String(value);
}

function capitalize(text: string) {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function monthLabel(month: string): string {
  const [y, m] = month.split("-").map(Number);
  return m >= 1 && m <= 12 ? `${capitalize(MONTHS_FR[m - 1])} ${y}` : month;
}

function dateLabel(dateStr: string): string {
  const [y, m, d] = dateStr.split("-").map(Number);
  if (!y || !m || !d) return dateStr;
  return `${d === 1 ? "1er" : d} ${MONTHS_FR[m - 1]} ${y}`;
}

function joinFr(items: string[]): string {
  return items.length <= 1 ? items.join("") : `${items.slice(0, -1).join(", ")} et ${items[items.length - 1]}`;
}

function periodDescription(period: DashboardPeriod): string {
  if (period.mode === "month") return monthLabel(period.month);
  if (period.mode === "range") {
    if (period.from && period.to) return `Du ${dateLabel(period.from)} au ${dateLabel(period.to)}`;
    if (period.from) return `Depuis le ${dateLabel(period.from)}`;
    if (period.to) return `Jusqu'au ${dateLabel(period.to)}`;
    return "Toutes les dates";
  }
  const quarters = [...period.quarters].sort();
  const which = quarters.length === 4 ? "toute l'année" : joinFr(quarters.map(q => `T${q}`));
  return `Année ${period.fiscalYear}, ${which}`;
}

const METRIC_LABELS: Record<DashboardMetric, string> = { hours: "Heures", activities: "Activités", revenue: "Revenus" };

// ---------------------------------------------------------------------------
// Small building blocks
// ---------------------------------------------------------------------------

function Segmented<T extends string>({
  id,
  label,
  value,
  options,
  onChange
}: {
  id: string;
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
}) {
  return (
    <div className="dash-field">
      <span className="dash-field-label" id={`${id}-label`}>
        {label}
      </span>
      <div className="dash-segmented" role="group" aria-labelledby={`${id}-label`}>
        {options.map(option => (
          <button
            key={option.value}
            type="button"
            className="dash-segment"
            aria-pressed={value === option.value}
            onClick={() => onChange(option.value)}
          >
            {option.label}
          </button>
        ))}
      </div>
    </div>
  );
}

function SelectField({
  id,
  label,
  value,
  onChange,
  children
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  children: ReactNode;
}) {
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

interface SplitPart {
  key: string;
  label: string;
  measures: Measures;
  swatch: string;
}

/** One whole split into parts: a thin bar, no text on it; the rows beside it carry the figures. */
function SplitBar({ parts, label }: { parts: SplitPart[]; label: string }) {
  const total = parts.reduce((sum, p) => sum + p.measures.hours, 0);
  if (total <= 0) return <div className="dash-split-bar dash-split-bar-empty" aria-hidden="true" />;
  return (
    <div className="dash-split-bar" role="img" aria-label={`${label} : ${parts.map(p => `${p.label} ${formatHours(p.measures.hours)}`).join(", ")}`}>
      {parts
        .filter(p => p.measures.hours > 0)
        .map(p => (
          <span
            key={p.key}
            className={`dash-split-part dash-swatch-${p.swatch}`}
            style={{ flexGrow: p.measures.hours }}
            title={`${p.label} : ${formatHours(p.measures.hours)}`}
          />
        ))}
    </div>
  );
}

function SplitRow({ part, nested = false }: { part: SplitPart; nested?: boolean }) {
  return (
    <li className={`dash-split-row${nested ? " dash-split-row-nested" : ""}`}>
      <span className={`dash-swatch dash-swatch-${part.swatch}`} aria-hidden="true" />
      <span className="dash-split-name">{part.label}</span>
      <span className="dash-split-hours">{formatHours(part.measures.hours)}</span>
      <span className="dash-split-count">{formatActivities(part.measures.activities)}</span>
    </li>
  );
}

// ---------------------------------------------------------------------------
// Horizontal bars with a table view
// ---------------------------------------------------------------------------

const VISIBLE_ROWS = 10;

function BarList({
  rows,
  metric,
  measures,
  onSelect,
  selectedKey
}: {
  rows: BreakdownRow[];
  metric: DashboardMetric;
  measures: DashboardMetric[];
  onSelect?: (key: string) => void;
  selectedKey?: string;
}) {
  const max = Math.max(0, ...rows.map(r => r[metric]));
  const [active, setActive] = useState<number | null>(null);
  const [focusIndex, setFocusIndex] = useState(0);
  const itemRefs = useRef<(HTMLLIElement | null)[]>([]);
  const showTooltip = measures.length > 1;

  const moveFocus = (e: KeyboardEvent<HTMLLIElement>, index: number) => {
    if (onSelect && (e.key === "Enter" || e.key === " ")) {
      e.preventDefault();
      onSelect(rows[index].key);
      return;
    }
    const last = rows.length - 1;
    const next = e.key === "ArrowDown" ? Math.min(last, index + 1) : e.key === "ArrowUp" ? Math.max(0, index - 1) : e.key === "Home" ? 0 : e.key === "End" ? last : null;
    if (next === null) return;
    e.preventDefault();
    setFocusIndex(next);
    itemRefs.current[next]?.focus();
  };

  return (
    <ul className="dash-bars" role={onSelect ? "group" : undefined} onPointerLeave={() => setActive(null)}>
      {rows.map((row, i) => (
        <li
          key={row.key}
          ref={el => {
            itemRefs.current[i] = el;
          }}
          className={`dash-bar-row${onSelect ? " dash-bar-row-link" : ""}`}
          role={onSelect ? "button" : undefined}
          aria-pressed={onSelect ? selectedKey === row.key : undefined}
          onClick={onSelect ? () => onSelect(row.key) : undefined}
          tabIndex={i === Math.min(focusIndex, rows.length - 1) ? 0 : -1}
          onPointerEnter={() => setActive(i)}
          onFocus={() => {
            setActive(i);
            setFocusIndex(i);
          }}
          onBlur={() => setActive(null)}
          onKeyDown={e => moveFocus(e, i)}
        >
          <span className="dash-bar-label" title={row.label}>
            {row.label}
          </span>
          <span className="dash-bar-track">
            <span className="dash-bar" style={{ ["--ratio" as string]: max > 0 ? Math.max(0, row[metric]) / max : 0 }} aria-hidden="true" />
            <span className="dash-bar-value">{formatMetric(row[metric], metric)}</span>
          </span>
          {showTooltip && active === i && (
            <span className="dash-tooltip" aria-hidden="true">
              {measures.map(m => (
                <span key={m} className="dash-tooltip-row">
                  <strong>{formatMetric(row[m], m)}</strong> {METRIC_LABELS[m].toLowerCase()}
                </span>
              ))}
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}

function BreakdownCard({
  id,
  title,
  dimension,
  rows,
  metric,
  measures = ["hours", "activities", "revenue"],
  note,
  truncate = true,
  onSelect,
  selectedKey
}: {
  id: string;
  title: string;
  dimension: string;
  rows: BreakdownRow[];
  metric: DashboardMetric;
  measures?: DashboardMetric[];
  note?: string;
  truncate?: boolean;
  /** Makes each bar a filter: called with the row's key. */
  onSelect?: (key: string) => void;
  selectedKey?: string;
}) {
  const [showTable, setShowTable] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const hidden = truncate && !showAll ? Math.max(0, rows.length - VISIBLE_ROWS) : 0;
  const shown = hidden > 0 ? rows.slice(0, VISIBLE_ROWS) : rows;

  return (
    <section className="dash-card dash-breakdown" aria-labelledby={`${id}-title`}>
      <div className="dash-card-header">
        <h3 className="dash-card-title" id={`${id}-title`}>
          {title}
        </h3>
        {rows.length > 0 && (
          <button type="button" className="dash-view-toggle" aria-pressed={showTable} onClick={() => setShowTable(v => !v)}>
            Tableau
          </button>
        )}
      </div>
      {rows.length === 0 ? (
        <p className="dash-empty">Aucune donnée pour ces filtres.</p>
      ) : showTable ? (
        <div className="dash-table-wrap">
          <table className="dash-table">
            <caption className="sr-only">{title}</caption>
            <thead>
              <tr>
                <th scope="col">{dimension}</th>
                {measures.map(m => (
                  <th key={m} scope="col" className="text-right">
                    {METRIC_LABELS[m]}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map(row => (
                <tr key={row.key}>
                  <th scope="row">{row.label}</th>
                  {measures.map(m => (
                    <td key={m} className="text-right">
                      {m === "revenue" ? formatCurrency(row.revenue) : formatMetric(row[m], m)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <>
          <BarList rows={shown} metric={metric} measures={measures} onSelect={onSelect} selectedKey={selectedKey} />
          {hidden > 0 && (
            <button type="button" className="dash-more" onClick={() => setShowAll(true)}>
              Afficher {plural(hidden, "autre ligne", "autres lignes")}
            </button>
          )}
        </>
      )}
      {note && <p className="dash-card-note">{note}</p>}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Revenue per month, beside the previous year
// ---------------------------------------------------------------------------

const MONTH_PARTS = [
  { field: "billed", label: "Facturé", swatch: "billed" },
  { field: "toBill", label: "À facturer", swatch: "to-bill" },
  { field: "unconfirmed", label: "Non confirmé", swatch: "unconfirmed" }
] as const;

function MonthComparison({ rows, selectedKey, onSelect }: { rows: MonthRevenue[]; selectedKey: string; onSelect: (month: string) => void }) {
  const max = Math.max(0, ...rows.map(r => Math.max(r.total, r.previous)));
  const percent = (value: number) => `${max > 0 ? (Math.max(0, value) / max) * 100 : 0}%`;
  return (
    <section className="dash-card" aria-labelledby="dash-compare-title">
      <div className="dash-card-header dash-card-header-wrap">
        <h3 className="dash-card-title" id="dash-compare-title">
          Revenus par mois et année précédente
        </h3>
        <ul className="dash-legend">
          {MONTH_PARTS.map(p => (
            <li key={p.field}>
              <span className={`dash-swatch dash-swatch-${p.swatch}`} aria-hidden="true" />
              {p.label}
            </li>
          ))}
          <li>
            <span className="dash-swatch dash-swatch-previous" aria-hidden="true" />
            Année précédente
          </li>
        </ul>
      </div>
      {max <= 0 ? (
        <p className="dash-empty">Aucun revenu pour ces filtres.</p>
      ) : (
        <div className="dash-compare">
          {rows.map(row => (
            <button
              key={row.key}
              type="button"
              className="dash-compare-row"
              aria-pressed={selectedKey === row.key}
              title={MONTH_PARTS.map(p => `${p.label} : ${formatCurrency(row[p.field])}`).join("\n")}
              onClick={() => onSelect(row.key)}
            >
              <span className="dash-bar-label">{monthLabel(row.key)}</span>
              <span className="dash-compare-track" aria-hidden="true">
                {MONTH_PARTS.map(p => (
                  <span key={p.field} className={`dash-compare-part dash-swatch-${p.swatch}`} style={{ width: percent(row[p.field]) }} />
                ))}
                {row.previous > 0 && <span className="dash-compare-mark" style={{ left: percent(row.previous) }} />}
              </span>
              <span className="dash-compare-values">
                <span className="dash-bar-value">{moneyShort.format(row.total)}</span>
                <span className="dash-cell-sub">an dernier {moneyShort.format(row.previous)}</span>
              </span>
            </button>
          ))}
        </div>
      )}
      <p className="dash-card-note">Le montant de l'an dernier compte les activités facturées et confirmées. Cliquez sur un mois pour filtrer le tableau de bord.</p>
    </section>
  );
}

// ---------------------------------------------------------------------------
// The dashboard
// ---------------------------------------------------------------------------

const BILLING_SWATCH: Record<BillingStatus, string> = { billed: "billed", to_bill: "to-bill", unconfirmed: "unconfirmed", free: "free" };
const BILLING_LABELS: Record<BillingStatus, string> = {
  billed: "Facturées",
  to_bill: "À facturer",
  unconfirmed: "Non confirmées",
  free: "Sans frais"
};

export function DashboardView() {
  const state = useAppState();
  const salaries = state.settings.salaries || [];
  const rooms: any[] = state.settings.rooms || [];

  const [filters, setFiltersState] = useState<ViewFilters>(sessionFilters);
  const [eveningStart, setEveningStart] = useState(() => readPref(EVENING_START_PREF_KEY, EVENING_OPTIONS, DEFAULT_EVENING_START));
  const [metric, setMetric] = useState<DashboardMetric>(() => readPref<DashboardMetric>(METRIC_KEY, ["hours", "activities", "revenue"], "hours"));
  const [selectedEmployeeId, setSelectedEmployeeId] = useState<string>(() => (salaries.length > 0 ? salaries[0].id : ""));

  const setFilters = (patch: Partial<ViewFilters>) => {
    setFiltersState(prev => {
      const next = { ...prev, ...patch };
      sessionFilters = next;
      return next;
    });
  };

  // Period actually applied: the top bar's quarters, one month of the selected fiscal year, or dates.
  const yearMonths = periodMonths({ mode: "quarters", fiscalYear: state.selected_year, quarters: [1, 2, 3, 4] });
  const now = new Date();
  const currentMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  const month = yearMonths.includes(filters.month) ? filters.month : yearMonths.includes(currentMonth) ? currentMonth : yearMonths[0] || currentMonth;
  const yearRange = getFiscalYearRange(state.selected_year);
  const from = filters.periodMode === "range" ? filters.from : "";
  const to = filters.periodMode === "range" ? filters.to : "";
  const period: DashboardPeriod =
    filters.periodMode === "month"
      ? { mode: "month", month }
      : filters.periodMode === "range"
        ? { mode: "range", from, to }
        : { mode: "quarters", fiscalYear: state.selected_year, quarters: state.selected_quarters };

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

  const summaryFor = (p: DashboardPeriod) => computeDashboardSummary({
    activities: state.activities,
    rooms,
    revenue,
    filters: { period: p, moment: filters.moment, eveningStart, department: filters.department, category: filters.category, room: filters.room },
    roomValue: act => getRoomsTariffTotal(act)
  });
  const summary = summaryFor(period);
  const monthComparison = compareMonths(summary, summaryFor(previousYearPeriod(period)));
  const toBill = listToBill(state.activities, formatDateStrLocal(now), revenue);

  // Clicking a bar filters on it; clicking it again removes that filter.
  const selectedMonth = filters.periodMode === "month" ? month : "";
  const toggleMonth = (key: string) => {
    if (key === selectedMonth) return setFilters({ periodMode: "quarters" });
    // A date range may cover another fiscal year, where the month list doesn't reach.
    if (yearMonths.includes(key)) return setFilters({ periodMode: "month", month: key });
    const [y, m] = key.split("-").map(Number);
    setFilters({ periodMode: "range", from: `${key}-01`, to: formatDateStrLocal(new Date(y, m, 0)) });
  };
  const toggle = (field: "department" | "category" | "room") => (key: string) => setFilters({ [field]: filters[field] === key ? "" : key });

  const canOpenActivities = canAccessView("activities");
  const canOpenReconciliation = canAccessView("validation");
  const attention = computeAttentionCounts(state.activities, state.selected_year, state.selected_quarters, reconciliationState.results);
  const attentionItems = [
    { count: toBill.length, text: plural(toBill.length, "activité passée à facturer", "activités passées à facturer"), tone: "danger", onClick: () => scrollToId("dash-to-bill"), show: true },
    { count: attention.drafts, text: plural(attention.drafts, "brouillon à compléter", "brouillons à compléter"), tone: "danger", onClick: () => openActivities({ statuses: ["brouillon"] }), show: canOpenActivities },
    { count: attention.awaitingClient, text: plural(attention.awaitingClient, "soumission en attente du client", "soumissions en attente du client"), tone: "warning", onClick: () => openActivities({ statuses: ["soumise"] }), show: canOpenActivities },
    { count: attention.glDiff, text: plural(attention.glDiff, "écart de montant avec le GL", "écarts de montant avec le GL"), tone: "danger", onClick: () => openReconciliation("diff"), show: canOpenReconciliation },
    { count: attention.glUnlogged, text: plural(attention.glUnlogged, "saisie absente du GL", "saisies absentes du GL"), tone: "warning", onClick: () => openReconciliation("unlogged"), show: canOpenReconciliation },
    { count: attention.glUnentered, text: plural(attention.glUnentered, "écriture du GL non saisie", "écritures du GL non saisies"), tone: "info", onClick: () => openReconciliation("unentered"), show: canOpenReconciliation }
  ].filter(item => item.count > 0 && item.show);
  const billedHours = billedStaffHours(state.activities, state.selected_year);
  const reconciliationRate = computeDashboardStats(state.activities, state.selected_year, state.selected_quarters, reconciliationState.results).reconciliationRate;

  // Filter choices: everything configured or found in the data, so a choice never vanishes when
  // another filter empties it.
  const liveActivities = state.activities.filter((a: any) => !a.deleted && a.name && a.name.trim());
  const departmentNames = [...new Set([...(state.settings.departments || []), ...liveActivities.map((a: any) => (a.department || "").trim()).filter(Boolean)])].sort((a, b) =>
    a.localeCompare(b, "fr")
  );
  const categoryNames = [
    ...new Set([
      ...rooms.flatMap(r => (r.pricing_grids || []).flatMap((g: any) => (g.client_types || []).map((ct: any) => (ct.name || "").trim()))),
      "Interne",
      "Externe"
    ])
  ]
    .filter(Boolean)
    .sort((a, b) => a.localeCompare(b, "fr"));
  const roomNames: string[] = rooms.map(r => r.name).filter(Boolean);

  const departmentLabel = (key: string) => (key === NO_DEPARTMENT_KEY ? "Sans département" : key);
  const categoryLabel = (key: string) => (key === NO_CATEGORY_KEY ? "Non précisée" : key);
  const roomLabel = (key: string, fallback: string) => (key === NO_ROOM_KEY ? "Autres lieux et sans salle" : fallback);
  const accountLabel = (code: string) => {
    if (code === OTHER_ACCOUNTS_KEY) return "Autres comptes";
    const description = (state.settings.accounts || []).find((a: any) => a.code === code)?.description;
    return description ? `${description} (${code})` : code;
  };

  const hasNarrowingFilter = filters.moment !== "all" || Boolean(filters.department || filters.category || filters.room);
  const filtersChanged = hasNarrowingFilter || filters.periodMode !== "quarters";
  const splitsRevenue = filters.moment !== "all" || Boolean(filters.room);

  const billingParts: SplitPart[] = (["billed", "to_bill", "unconfirmed", "free"] as BillingStatus[]).map(status => ({
    key: status,
    label: BILLING_LABELS[status],
    measures: summary.billing[status],
    swatch: BILLING_SWATCH[status]
  }));
  const unbilled = billingParts.slice(1);
  const unbilledTotal: Measures = {
    hours: unbilled.reduce((s, p) => s + p.measures.hours, 0),
    activities: unbilled.reduce((s, p) => s + p.measures.activities, 0),
    revenue: unbilled.reduce((s, p) => s + p.measures.revenue, 0)
  };
  const momentParts: SplitPart[] = [
    { key: "day", label: "Jour", measures: summary.moments.day, swatch: "day" },
    { key: "evening", label: "Soir", measures: summary.moments.evening, swatch: "evening" }
  ];

  const ranked = (rows: BreakdownRow[]) => rankRows(rows, metric).filter(r => r[metric] > 0);
  const monthRows = summary.byMonth.map(r => ({ ...r, label: monthLabel(r.key) }));
  const departmentRows = ranked(summary.byDepartment.map(r => ({ ...r, label: departmentLabel(r.key) })));
  const categoryRows = ranked(summary.byCategory.map(r => ({ ...r, label: categoryLabel(r.key) })));
  const roomRows = ranked(summary.byRoom.map(r => ({ ...r, label: roomLabel(r.key, r.label) })));
  const accountRows: BreakdownRow[] = foldAccounts(summary.byAccount).map(r => ({ key: r.key, label: accountLabel(r.key), hours: 0, activities: 0, revenue: r.revenue }));
  const isEmpty = summary.totals.activities === 0;

  const empStats = selectedEmployeeId ? computeEmployeeStats(selectedEmployeeId, getActivities(), state.selected_year, state.selected_quarters, salaries) : null;
  const jobYearlyStats = computeJobsYearlyHours(state.activities, state.selected_year, salaries);

  return (
    <div className="dashboard">
      <section className="dash-filters" aria-label="Filtres du tableau de bord">
        <div className="dash-filter-row">
          <Segmented<PeriodMode>
            id="dash-period"
            label="Période"
            value={filters.periodMode}
            options={[
              { value: "quarters", label: "Trimestres choisis" },
              { value: "month", label: "Un mois" },
              { value: "range", label: "Dates" }
            ]}
            onChange={periodMode =>
              setFilters(
                periodMode === "range" && !filters.from && !filters.to && yearRange ? { periodMode, from: yearRange.start, to: yearRange.end } : { periodMode }
              )
            }
          />
          {filters.periodMode === "month" && (
            <SelectField id="dash-month" label="Mois" value={month} onChange={value => setFilters({ month: value })}>
              {yearMonths.map(m => (
                <option key={m} value={m}>
                  {monthLabel(m)}
                </option>
              ))}
            </SelectField>
          )}
          {filters.periodMode === "range" && (
            <>
              <div className="dash-field">
                <label className="dash-field-label" htmlFor="dash-from">
                  Du
                </label>
                <input id="dash-from" type="date" className="dash-select dash-date" value={filters.from} max={filters.to || undefined} onChange={e => setFilters({ from: e.target.value })} />
              </div>
              <div className="dash-field">
                <label className="dash-field-label" htmlFor="dash-to">
                  Au
                </label>
                <input id="dash-to" type="date" className="dash-select dash-date" value={filters.to} min={filters.from || undefined} onChange={e => setFilters({ to: e.target.value })} />
              </div>
            </>
          )}
          <Segmented<MomentFilter>
            id="dash-moment"
            label="Moment"
            value={filters.moment}
            options={[
              { value: "all", label: "Jour et soir" },
              { value: "day", label: "Jour" },
              { value: "evening", label: "Soir" }
            ]}
            onChange={moment => setFilters({ moment })}
          />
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
        </div>
        <div className="dash-filter-row">
          <SelectField id="dash-department" label="Département" value={filters.department} onChange={department => setFilters({ department })}>
            <option value="">Tous</option>
            {departmentNames.map(d => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
            <option value={NO_DEPARTMENT_KEY}>Sans département</option>
          </SelectField>
          <SelectField id="dash-category" label="Catégorie de client" value={filters.category} onChange={category => setFilters({ category })}>
            <option value="">Toutes</option>
            {categoryNames.map(c => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
            <option value={NO_CATEGORY_KEY}>Non précisée</option>
          </SelectField>
          <SelectField id="dash-room" label="Salle" value={filters.room} onChange={room => setFilters({ room })}>
            <option value="">Toutes</option>
            {roomNames.map(r => (
              <option key={r} value={r}>
                {r}
              </option>
            ))}
            <option value={NO_ROOM_KEY}>Autres lieux et sans salle</option>
          </SelectField>
          {filtersChanged && (
            <button type="button" className="dash-reset" onClick={() => setFilters({ ...DEFAULT_FILTERS })}>
              Réinitialiser les filtres
            </button>
          )}
        </div>
        <p className="dash-scope" aria-live="polite">
          {periodDescription(period)} : {formatActivities(summary.totals.activities)}
          {hasNarrowingFilter ? " correspondant aux filtres." : "."}
          {splitsRevenue && " Avec un filtre de salle ou de moment, le revenu d'une activité est réparti selon ses heures."}
        </p>
      </section>

      <div className="stats-grid">
        <div className="stat-card">
          <span className="stat-label">Activités</span>
          <span className="stat-value">{summary.totals.activities}</span>
          <span className="stat-desc">Commencent dans la période</span>
        </div>
        <div className="stat-card">
          <span className="stat-label">Heures de réservation</span>
          <span className="stat-value">{formatHours(summary.totals.hours)}</span>
          <span className="stat-desc">Plages réservées, salle par salle</span>
        </div>
        <div className="stat-card">
          <span className="stat-label">Revenus</span>
          <span className="stat-value">{formatCurrency(summary.totals.revenue)}</span>
          <span className="stat-desc">Dont {formatCurrency(summary.billing.billed.revenue)} facturés · Gratuités internes : {formatCurrency(summary.totals.internalFreeValue)}</span>
        </div>
        <div className="stat-card">
          <span className="stat-label">Taux de rapprochement</span>
          <span className="stat-value">{reconciliationRate}%</span>
          <span className="stat-desc">Dernier rapprochement, toutes périodes</span>
        </div>
      </div>

      {attentionItems.length > 0 && (
        <section className="attention-card" aria-labelledby="attention-title">
          <h3 id="attention-title" className="dash-card-title">
            À traiter
          </h3>
          <ul className="attention-list">
            {attentionItems.map(item => (
              <li key={item.text}>
                <button type="button" className={`attention-item attention-${item.tone}`} onClick={item.onClick}>
                  {item.text}
                  <span aria-hidden="true">→</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {isEmpty ? (
        <section className="dash-card dash-empty-state">
          <p>Aucune activité ne correspond à cette période et à ces filtres.</p>
          {filtersChanged && (
            <button type="button" className="btn btn-secondary" onClick={() => setFilters({ ...DEFAULT_FILTERS })}>
              Réinitialiser les filtres
            </button>
          )}
        </section>
      ) : (
        <>
          <div className="dash-split-grid">
            <section className="dash-card" aria-labelledby="dash-billing-title">
              <div className="dash-card-header">
                <h3 className="dash-card-title" id="dash-billing-title">
                  Heures facturées et non facturées
                </h3>
              </div>
              <SplitBar parts={billingParts} label="Heures selon la facturation" />
              <ul className="dash-split-list">
                <SplitRow part={billingParts[0]} />
                <li className="dash-split-group">
                  <div className="dash-split-row dash-split-row-total">
                    <span className="dash-swatch dash-swatch-none" aria-hidden="true" />
                    <span className="dash-split-name">Non facturées</span>
                    <span className="dash-split-hours">{formatHours(unbilledTotal.hours)}</span>
                    <span className="dash-split-count">{formatActivities(unbilledTotal.activities)}</span>
                  </div>
                  <ul className="dash-split-list">
                    {unbilled.map(part => (
                      <SplitRow key={part.key} part={part} nested />
                    ))}
                  </ul>
                </li>
              </ul>
              <p className="dash-card-note">
                À facturer : confirmées, pas encore facturées. Non confirmées : brouillons et soumissions envoyées. Sans frais : aucun revenu saisi.
              </p>
            </section>

            <section className="dash-card" aria-labelledby="dash-moment-title">
              <div className="dash-card-header">
                <h3 className="dash-card-title" id="dash-moment-title">
                  Jour ou soir
                </h3>
                <span className="dash-card-meta">Soir à partir de {eveningStart.replace(":00", " h")}</span>
              </div>
              <SplitBar parts={momentParts} label="Heures de jour et de soir" />
              <ul className="dash-split-list">
                {momentParts.map(part => (
                  <SplitRow key={part.key} part={part} />
                ))}
              </ul>
              {(summary.moments.both > 0 || summary.moments.untimed > 0) && (
                <p className="dash-card-note">
                  {summary.moments.both > 0 && `${formatActivities(summary.moments.both)} de jour et de soir, ${summary.moments.both > 1 ? "comptées" : "comptée"} dans les deux. `}
                  {summary.moments.untimed > 0 && `${formatActivities(summary.moments.untimed)} sans heure de début, ${summary.moments.untimed > 1 ? "non classées" : "non classée"}.`}
                </p>
              )}
            </section>
          </div>

          {monthComparison.length > 0 && <MonthComparison rows={monthComparison} selectedKey={selectedMonth} onSelect={toggleMonth} />}

          <div className="dash-section-header">
            <h3 className="dash-section-title">Répartition</h3>
            <Segmented<DashboardMetric>
              id="dash-metric"
              label="Mesurer en"
              value={metric}
              options={[
                { value: "hours", label: "Heures" },
                { value: "activities", label: "Activités" },
                { value: "revenue", label: "Revenus" }
              ]}
              onChange={value => {
                setMetric(value);
                writePref(METRIC_KEY, value);
              }}
            />
          </div>

          <div className="dash-breakdown-grid">
            {filters.periodMode !== "month" && monthRows.length > 0 && (
              <BreakdownCard id="dash-by-month" title="Par mois" dimension="Mois" rows={monthRows} metric={metric} truncate={false} note="Une activité compte dans le mois où elle commence." onSelect={toggleMonth} />
            )}
            <BreakdownCard id="dash-by-department" title="Par département" dimension="Département" rows={departmentRows} metric={metric} onSelect={toggle("department")} selectedKey={filters.department} />
            <BreakdownCard
              id="dash-by-category"
              title="Par catégorie de client"
              dimension="Catégorie de client"
              rows={categoryRows}
              metric={metric}
              onSelect={toggle("category")}
              selectedKey={filters.category}
              note="Le type de client choisi dans la grille tarifaire de la salle, sinon interne ou externe."
            />
            <BreakdownCard
              id="dash-by-room"
              title="Par salle"
              dimension="Salle"
              rows={roomRows}
              metric={metric}
              onSelect={toggle("room")}
              selectedKey={filters.room}
              note="Une activité dans plusieurs salles compte dans chacune."
            />
            <BreakdownCard
              id="dash-by-account"
              title="Revenus par compte du Grand Livre"
              dimension="Compte"
              rows={accountRows}
              metric="revenue"
              measures={["revenue"]}
              truncate={false}
              note="Lignes de facturation et revenus du bar."
            />
          </div>
        </>
      )}

      {toBill.length > 0 && (
        <section className="dash-card" id="dash-to-bill" aria-labelledby="dash-to-bill-title">
          <div className="dash-card-header dash-card-header-wrap">
            <h3 className="dash-card-title" id="dash-to-bill-title">
              À facturer
            </h3>
            <span className="dash-card-meta">
              {formatActivities(toBill.length)} · {formatCurrency(toBill.reduce((sum, r) => sum + r.amount, 0))}
            </span>
          </div>
          <div className="dash-table-wrap dash-table-scroll">
            <table className="dash-table">
              <caption className="sr-only">Activités passées à facturer</caption>
              <thead>
                <tr>
                  <th scope="col">Activité</th>
                  <th scope="col">Terminée le</th>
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
                      {dateLabel(row.dateEnd)}
                      <span className={`dash-cell-sub${row.daysSince > 30 ? " dash-late" : ""}`}>il y a {plural(row.daysSince, "jour", "jours")}</span>
                    </td>
                    <td className="text-right">{formatCurrency(row.amount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="dash-card-note">Activités passées et confirmées, toutes périodes confondues, sans tenir compte des filtres.</p>
        </section>
      )}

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
