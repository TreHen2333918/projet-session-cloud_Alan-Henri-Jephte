/**
 * dashboard-view.tsx - The management dashboard: filters, KPIs, charts and tables.
 *
 * Built for the "Tableau de bord de gestion" needs (month, department, client category and
 * day/evening filters; billed vs unbilled hours; horizontal bars; a cross table instead of Excel).
 * Every figure comes from dashboard-analytics.ts (pure, unit-tested); this file only lays them out
 * and wires the interactions:
 *   - the filter bar applies to everything except the "À facturer" list, which spans all periods;
 *   - clicking a month bar or a department bar sets that filter;
 *   - KPI cards and "À traiter" items open the matching filtered list;
 *   - "À facturer" rows open the activity.
 *
 * Fully reactive via useAppState(): any appState change re-renders, and useChart() redraws.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { Chart, type ChartConfiguration } from "chart.js/auto";
import { useAppState } from "../state/state.ts";
import { formatCurrency, getRoomsTariffTotal } from "../utils/utils.ts";
import { computeAttentionCounts, formatPeriodLabel } from "../dashboard.ts";
import {
  EMPTY_FILTERS,
  computeBreakdown,
  computeKpis,
  computeMonthlyRevenue,
  computeRoomOccupancy,
  computeStaffHoursByJob,
  departmentOptions,
  filterActivities,
  listToBill,
  monthLabel,
  monthsOfPeriod,
  previousFiscalYear,
  type DashboardFilters,
  type GroupBy,
  type Valuation
} from "../dashboard-analytics.ts";
import { computeActivityFinancials } from "../activities-dom/financial-summary.ts";
import { openActivityDrawer } from "../activities-dom/financials.ts";
import { formatDateStrLocal } from "../state/date-helpers.ts";
import { reconciliationState } from "../services/reconciliation.ts";
import { setCurrentView } from "../state/view-state.ts";
import { saveUiState } from "../state/ui-state.ts";
import { canAccessView } from "../state/permissions.ts";

const FILTERS_KEY = "outil_marie_dashboard_filters";

Chart.defaults.font.family = '"Inter Tight Variable", ui-sans-serif, system-ui, sans-serif';
Chart.defaults.font.size = 12;

// Chart colours from the design system (styles/_variables.scss): indigo for money already in,
// lighter tints for what is still to come, slate for last year.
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

function plural(n: number, singular: string, pluralForm: string) {
  return `${n} ${n > 1 ? pluralForm : singular}`;
}

const hoursFormat = new Intl.NumberFormat("fr-CA", { maximumFractionDigits: 1 });
function formatHours(h: number) {
  return `${hoursFormat.format(h)} h`;
}

const compactMoney = new Intl.NumberFormat("fr-CA", { style: "currency", currency: "CAD", maximumFractionDigits: 0 });

function formatDay(dateStr: string) {
  const [y, m, d] = dateStr.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString("fr-CA", { day: "numeric", month: "short", year: "numeric" });
}

// --- Saved filters ---------------------------------------------------------------------------

function loadFilters(): DashboardFilters {
  try {
    const raw = localStorage.getItem(FILTERS_KEY);
    return raw ? { ...EMPTY_FILTERS, ...JSON.parse(raw) } : EMPTY_FILTERS;
  } catch {
    return EMPTY_FILTERS;
  }
}

function saveFilters(filters: DashboardFilters) {
  try {
    localStorage.setItem(FILTERS_KEY, JSON.stringify(filters));
  } catch {
    // Per-viewer convenience only.
  }
}

// --- Charts ----------------------------------------------------------------------------------

// Creates a Chart.js instance on `canvasRef` from `buildConfig()` and destroys it on the next
// render/unmount. No dependency array on purpose: every appState or filter change redraws.
function useChart(canvasRef: RefObject<HTMLCanvasElement | null>, buildConfig: () => ChartConfiguration) {
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const chart = new Chart(ctx, buildConfig());
    return () => chart.destroy();
  });
}

function moneyTick(value: string | number) {
  return compactMoney.format(Number(value));
}

function horizontalBarOptions(p: Palette, stacked: boolean, formatValue: (v: number) => string, onPick?: (index: number) => void) {
  return {
    indexAxis: "y" as const,
    responsive: true,
    maintainAspectRatio: false,
    onClick: onPick ? (_e: unknown, elements: { index: number }[]) => elements[0] && onPick(elements[0].index) : undefined,
    onHover: onPick
      ? (e: any, elements: unknown[]) => {
          if (e?.native?.target) e.native.target.style.cursor = elements.length ? "pointer" : "default";
        }
      : undefined,
    plugins: {
      legend: { display: stacked, position: "bottom" as const, align: "start" as const, labels: { color: p.text, boxWidth: 10, boxHeight: 10 } },
      tooltip: { callbacks: { label: (c: any) => `${c.dataset.label ? `${c.dataset.label} : ` : ""}${formatValue(c.parsed.x)}` } }
    },
    scales: {
      x: { stacked, grid: { color: p.grid }, border: { display: false }, ticks: { color: p.text, callback: (v: string | number) => formatValue(Number(v)) } },
      y: { stacked, grid: { display: false }, border: { color: p.grid }, ticks: { color: p.text, autoSkip: false } }
    }
  };
}

// Horizontal charts grow with their row count so long labels never get squeezed.
function barHeight(rows: number) {
  return Math.max(200, rows * 34 + 60);
}

// Long department names are cut on the axis; the tooltip shows them in full.
function shortLabel(label: string, max = 32) {
  return label.length > max ? `${label.slice(0, max - 1)}…` : label;
}

// --- Small building blocks -------------------------------------------------------------------

function Panel({ id, title, subtitle, actions, children, wide }: { id?: string; title: string; subtitle?: string; actions?: ReactNode; children: ReactNode; wide?: boolean }) {
  return (
    <section id={id} className={`chart-card dash-panel${wide ? " dash-panel-wide" : ""}`} aria-labelledby={id ? `${id}-title` : undefined}>
      <div className="chart-header">
        <div>
          <h2 id={id ? `${id}-title` : undefined} className="chart-title">
            {title}
          </h2>
          {subtitle && <p className="dash-subtitle">{subtitle}</p>}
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
        <button key={o.value} type="button" className={value === o.value ? "active" : ""} aria-pressed={value === o.value} onClick={() => onChange(o.value)}>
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

// --- The view --------------------------------------------------------------------------------

export function DashboardView() {
  const state = useAppState();
  const year = state.selected_year;
  const quarters = state.selected_quarters;
  const isDark = state.settings.theme === "dark";
  const p = isDark ? PALETTE.dark : PALETTE.light;
  const canOpenActivities = canAccessView("activities");
  const canOpenReconciliation = canAccessView("validation");

  const [filters, setFiltersState] = useState<DashboardFilters>(loadFilters);
  const [groupBy, setGroupBy] = useState<GroupBy>("month");
  const [departmentMetric, setDepartmentMetric] = useState<"money" | "hours">("money");

  const setFilters = (update: (f: DashboardFilters) => DashboardFilters) =>
    setFiltersState(prev => {
      const next = update(prev);
      saveFilters(next);
      return next;
    });

  const months = monthsOfPeriod(year, quarters);
  // A saved month outside the current period (the year or quarters changed) no longer applies.
  const effective: DashboardFilters = months.some(m => m.key === filters.month) ? filters : { ...filters, month: "" };
  const activeFilterCount = Object.values(effective).filter(Boolean).length;

  // One subtotal per activity per render: several indicators ask for it.
  const valuation: Valuation = useMemo(() => {
    const cache = new Map<any, number>();
    return {
      subtotal: act => {
        if (!cache.has(act)) cache.set(act, computeActivityFinancials(act).subtotal);
        return cache.get(act)!;
      },
      roomValue: act => getRoomsTariffTotal(act)
    };
    // The settings (rates, rooms) feed the subtotal, so a settings change must drop the cache.
  }, [state.activities, state.settings]);

  const today = formatDateStrLocal(new Date());
  const acts = filterActivities(state.activities, year, quarters, effective);
  const actsAllMonths = filterActivities(state.activities, year, quarters, { ...effective, month: "" });
  const previousActs = filterActivities(state.activities, previousFiscalYear(year), quarters, { ...effective, month: "" });

  const kpis = computeKpis(acts, valuation);
  const monthly = computeMonthlyRevenue(actsAllMonths, previousActs, year, quarters, valuation);
  const rooms = computeRoomOccupancy(acts);
  // The 12 biggest departments for the chosen measure; departments at zero aren't drawn.
  const departmentValue = (d: { billed: number; confirmed: number; roomHours: number }) => (departmentMetric === "money" ? d.billed + d.confirmed : d.roomHours);
  const departments = computeBreakdown(acts, "department", valuation)
    .rows.filter(d => departmentValue(d) > 0)
    .sort((a, b) => departmentValue(b) - departmentValue(a))
    .slice(0, 12);
  const staff = computeStaffHoursByJob(acts, state.settings.salaries || []);
  const toBill = listToBill(state.activities, today, valuation);
  const toBillTotal = toBill.reduce((sum, r) => sum + r.amount, 0);
  const breakdown = computeBreakdown(acts, groupBy, valuation);

  const period = formatPeriodLabel(year, quarters);
  const scope = effective.month ? monthLabel(effective.month) : period;
  const glImported = reconciliationState.results.length > 0;
  const attention = computeAttentionCounts(state.activities, year, quarters, reconciliationState.results);
  const deptOptions = departmentOptions(state.settings.departments || [], state.activities);

  const hasMonthlyData = [...monthly.billed, ...monthly.confirmed, ...monthly.pending, ...monthly.previousYear].some(v => v !== 0);
  const departmentValues = departments.map(departmentValue);
  const hasDepartmentData = departments.length > 0;

  // --- Charts ---
  const monthlyRef = useRef<HTMLCanvasElement>(null);
  const roomsRef = useRef<HTMLCanvasElement>(null);
  const departmentsRef = useRef<HTMLCanvasElement>(null);
  const staffRef = useRef<HTMLCanvasElement>(null);

  useChart(monthlyRef, () => ({
    type: "bar",
    data: {
      labels: monthly.months.map(m => m.label),
      datasets: [
        { type: "line", label: `Année précédente (${previousFiscalYear(year)})`, data: monthly.previousYear, borderColor: p.previous, backgroundColor: p.previous, borderWidth: 1.5, borderDash: [4, 4], pointRadius: 2, tension: 0.25, order: 0 },
        { label: "Facturé", data: monthly.billed, backgroundColor: p.billed, borderRadius: 2, stack: "rev", order: 1, maxBarThickness: 44 },
        { label: "Confirmé, à facturer", data: monthly.confirmed, backgroundColor: p.confirmed, borderRadius: 2, stack: "rev", order: 1, maxBarThickness: 44 },
        { label: "En attente du client", data: monthly.pending, backgroundColor: p.pending, borderRadius: 2, stack: "rev", order: 1, maxBarThickness: 44 }
      ]
    } as any,
    options: {
      responsive: true,
      maintainAspectRatio: false,
      onClick: (_e: unknown, elements: { index: number }[]) => {
        if (!elements[0]) return;
        const key = monthly.months[elements[0].index].key;
        setFilters(f => ({ ...f, month: f.month === key ? "" : key }));
      },
      onHover: (e: any, elements: unknown[]) => {
        if (e?.native?.target) e.native.target.style.cursor = elements.length ? "pointer" : "default";
      },
      plugins: {
        legend: { position: "bottom", align: "start", labels: { color: p.text, boxWidth: 10, boxHeight: 10 } },
        tooltip: { mode: "index", intersect: false, callbacks: { label: (c: any) => `${c.dataset.label} : ${formatCurrency(c.parsed.y)}` } }
      },
      scales: {
        x: { stacked: true, grid: { display: false }, border: { color: p.grid }, ticks: { color: p.text } },
        y: { stacked: true, grid: { color: p.grid }, border: { display: false }, ticks: { color: p.text, callback: moneyTick } }
      }
    } as any
  }));

  useChart(roomsRef, () => ({
    type: "bar",
    data: {
      labels: rooms.map(r => shortLabel(r.room)),
      datasets: [
        { label: "Jour", data: rooms.map(r => r.day), backgroundColor: p.day, borderRadius: 2, maxBarThickness: 22 },
        { label: "Soir (après 17 h)", data: rooms.map(r => r.evening), backgroundColor: p.evening, borderRadius: 2, maxBarThickness: 22 }
      ]
    },
    options: horizontalBarOptions(p, true, formatHours) as any
  }));

  useChart(departmentsRef, () => ({
    type: "bar",
    data: {
      labels: departments.map(d => shortLabel(d.label)),
      datasets: [{ label: "", data: departmentValues, backgroundColor: p.billed, borderRadius: 2, maxBarThickness: 22 }]
    },
    options: horizontalBarOptions(p, false, departmentMetric === "money" ? v => formatCurrency(v) : formatHours, index => {
      const key = departments[index]?.key;
      if (key && key !== "~") setFilters(f => ({ ...f, department: f.department === key ? "" : key }));
    }) as any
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
    options: horizontalBarOptions(p, true, formatHours) as any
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

  const clientTypes = effective.clientType ? [effective.clientType] : [];

  return (
    <div className="ds-stripe">
      {/* Filters: apply to every indicator below except "À facturer" */}
      <section className="dash-filters" aria-label="Filtres du tableau de bord">
        <label className="dash-filter">
          <span>Mois</span>
          <select className="select-input" value={effective.month} onChange={e => setFilters(f => ({ ...f, month: e.target.value }))}>
            <option value="">Toute la période ({period})</option>
            {months.map(m => (
              <option key={m.key} value={m.key}>
                {m.label}
              </option>
            ))}
          </select>
        </label>
        <label className="dash-filter">
          <span>Client</span>
          <select className="select-input" value={effective.clientType} onChange={e => setFilters(f => ({ ...f, clientType: e.target.value as DashboardFilters["clientType"] }))}>
            <option value="">Internes et externes</option>
            <option value="interne">Internes</option>
            <option value="externe">Externes</option>
          </select>
        </label>
        <label className="dash-filter dash-filter-wide">
          <span>Département</span>
          <select className="select-input" value={effective.department} onChange={e => setFilters(f => ({ ...f, department: e.target.value }))}>
            <option value="">Tous les départements</option>
            {deptOptions.map(d => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
          </select>
        </label>
        <label className="dash-filter">
          <span>Moment</span>
          <select className="select-input" value={effective.moment} onChange={e => setFilters(f => ({ ...f, moment: e.target.value as DashboardFilters["moment"] }))}>
            <option value="">Jour et soir</option>
            <option value="jour">Jour</option>
            <option value="soir">Soir (après 17 h)</option>
          </select>
        </label>
        {activeFilterCount > 0 && (
          <button type="button" className="btn btn-secondary dash-reset" onClick={() => setFilters(() => EMPTY_FILTERS)}>
            Réinitialiser les filtres ({activeFilterCount})
          </button>
        )}
      </section>

      <div className="stats-grid dash-kpis">
        <Kpi
          label="Revenus facturés"
          value={formatCurrency(kpis.billed)}
          desc={`Activités facturées ou terminées · ${scope}`}
          link="Voir les activités facturées →"
          onClick={canOpenActivities ? () => openActivities({ statuses: ["facturee", "terminee"], clientTypes }) : undefined}
        />
        <Kpi
          label="Revenus confirmés à venir"
          value={formatCurrency(kpis.confirmed)}
          desc={
            <>
              Approuvées ou planifiées · {scope}
              {kpis.pending > 0 && (
                <>
                  <br />+ {formatCurrency(kpis.pending)} en attente de réponse du client
                </>
              )}
            </>
          }
          link="Voir les activités confirmées →"
          onClick={canOpenActivities ? () => openActivities({ statuses: ["approuvee", "planifiee"], clientTypes }) : undefined}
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
          value={formatHours(kpis.roomHours)}
          desc={`${kpis.eveningShare} % en soirée · ${plural(kpis.count, "activité", "activités")} · ${scope}`}
        />
        <Kpi
          label="Salles prêtées aux services internes"
          value={formatCurrency(kpis.internalRoomValue)}
          desc={`Valeur au tarif des salles, non facturée · ${plural(kpis.internalCount, "activité interne", "activités internes")}`}
          link="Voir les activités internes →"
          onClick={canOpenActivities ? () => openActivities({ clientTypes: ["interne"] }) : undefined}
        />
      </div>

      <section className="attention-card" aria-labelledby="attention-title">
        <div className="attention-header">
          <h2 id="attention-title" className="chart-title">
            À traiter
          </h2>
          <span className="stat-desc">{period}</span>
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
        wide
        title={`Revenus par mois · ${year}`}
        subtitle="Facturé, confirmé et en attente, comparés aux mêmes mois de l'année précédente. Cliquez sur un mois pour filtrer le tableau de bord."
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
        <Panel id="dash-rooms" title="Occupation des salles" subtitle={`Heures réservées, jour et soir · ${scope}`}>
          {rooms.length > 0 ? (
            <div className="chart-container" style={{ height: barHeight(rooms.length) }}>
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
          {hasDepartmentData ? (
            <div className="chart-container" style={{ height: barHeight(departments.length) }}>
              <canvas ref={departmentsRef} aria-label="Indicateur par département" role="img" />
            </div>
          ) : (
            <EmptyChart>Rien à afficher par département pour cette période et ces filtres.</EmptyChart>
          )}
        </Panel>
      </div>

      <div className="charts-grid dash-two">
        <Panel id="dash-staff" title="Heures du personnel par emploi" subtitle={`Facturées : activité facturée ou terminée · ${scope}`}>
          {staff.length > 0 ? (
            <div className="chart-container" style={{ height: barHeight(staff.length) }}>
              <canvas ref={staffRef} aria-label="Heures du personnel par emploi" role="img" />
            </div>
          ) : (
            <EmptyChart>Aucune heure de personnel pour cette période et ces filtres.</EmptyChart>
          )}
        </Panel>

        <Panel id="dash-to-bill" title="À facturer" subtitle="Activités passées, approuvées ou planifiées, sans facture · toutes périodes, plus anciennes d'abord">
          {toBill.length === 0 ? (
            <EmptyChart>Toutes les activités passées sont facturées.</EmptyChart>
          ) : (
            <div className="table-responsive dash-table-scroll">
              <table className="dash-table">
                <thead>
                  <tr>
                    <th>Activité</th>
                    <th>Fin</th>
                    <th className="text-right">Montant</th>
                  </tr>
                </thead>
                <tbody>
                  {toBill.map(row => (
                    <tr key={row.id}>
                      <td>
                        {canOpenActivities ? (
                          <button type="button" className="dash-row-link" onClick={() => openActivityDrawer(row.id)}>
                            {row.name}
                          </button>
                        ) : (
                          row.name
                        )}
                        {row.client && <span className="dash-cell-sub">{row.client}</span>}
                      </td>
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
        wide
        title="Analyse"
        subtitle={`Activités, heures et revenus regroupés · ${scope}`}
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
        {breakdown.rows.length === 0 ? (
          <EmptyChart>Aucune activité pour cette période et ces filtres.</EmptyChart>
        ) : (
          <div className="table-responsive">
            <table className="dash-table dash-analysis-table">
              <thead>
                <tr>
                  <th>{groupBy === "month" ? "Mois" : groupBy === "department" ? "Département" : "Catégorie de client"}</th>
                  <th className="text-right">Activités</th>
                  <th className="text-right">Heures de salle</th>
                  <th className="text-right">dont soir</th>
                  <th className="text-right">Heures personnel</th>
                  <th className="text-right">Facturé</th>
                  <th className="text-right">Confirmé</th>
                  <th className="text-right">Salles internes</th>
                </tr>
              </thead>
              <tbody>
                {breakdown.rows.map(row => {
                  const pick =
                    groupBy === "month" && row.key !== "~"
                      ? () => setFilters(f => ({ ...f, month: row.key }))
                      : groupBy === "department" && row.key !== "~"
                        ? () => setFilters(f => ({ ...f, department: row.key }))
                        : undefined;
                  return (
                    <tr key={row.key}>
                      <td>
                        {pick ? (
                          <button type="button" className="dash-row-link" onClick={pick} title="Filtrer le tableau de bord sur cette ligne">
                            {row.label}
                          </button>
                        ) : (
                          row.label
                        )}
                      </td>
                      <td className="text-right">{row.count}</td>
                      <td className="text-right">{formatHours(row.roomHours)}</td>
                      <td className="text-right">{formatHours(row.eveningHours)}</td>
                      <td className="text-right">{formatHours(row.staffHours)}</td>
                      <td className="text-right">{formatCurrency(row.billed)}</td>
                      <td className="text-right">{formatCurrency(row.confirmed)}</td>
                      <td className="text-right">{formatCurrency(row.internalValue)}</td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr>
                  <td>Total</td>
                  <td className="text-right">{breakdown.total.count}</td>
                  <td className="text-right">{formatHours(breakdown.total.roomHours)}</td>
                  <td className="text-right">{formatHours(breakdown.total.eveningHours)}</td>
                  <td className="text-right">{formatHours(breakdown.total.staffHours)}</td>
                  <td className="text-right">{formatCurrency(breakdown.total.billed)}</td>
                  <td className="text-right">{formatCurrency(breakdown.total.confirmed)}</td>
                  <td className="text-right">{formatCurrency(breakdown.total.internalValue)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </Panel>
    </div>
  );
}
