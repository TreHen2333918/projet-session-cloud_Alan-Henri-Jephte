/**
 * generate-demo-data.ts - Builds a set of FICTIONAL but consistent data for demos and tests, in the
 * app's own backup format (the same JSON as « Sauvegarde & Export »).
 *
 *   npx tsx scripts/generate-demo-data.ts            -> demo/donnees-fictives.json
 *
 * Deterministic (seeded random), so running it twice gives the same file.
 *
 * Consistency rules:
 *   - Configuration = the app's default configuration (rooms, staff, services, departments) plus
 *     room prices, GL accounts and setup fees, which the defaults leave empty.
 *   - "CLIENT EXTERNE" activities are externe; every department is interne. Interne clients aren't
 *     billed for the room (as in the app), only for staff, equipment and fees.
 *   - The state follows the date: past events are billed or completed (a few still "à facturer"),
 *     upcoming ones are planned or approved, far-off ones are drafts or quotes sent to the client.
 *   - Distributions (amounts per GL account) add up to exactly the subtotal the app computes from
 *     the reservations, and billed activities carry an "RI" invoice reference.
 *   - Every id starts with "demo-" and every activity says « Donnée fictive » in its notes, so the
 *     set is easy to spot and remove before the team's real data goes in.
 */
import { writeFileSync, mkdirSync } from "node:fs";
import { DEFAULT_CONFIG } from "../src/state/config-defaults.ts";

// --- Deterministic random -------------------------------------------------------------------

let seed = 20261130;
function rand(): number {
  // mulberry32
  seed |= 0;
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const pick = <T>(arr: readonly T[]): T => arr[Math.floor(rand() * arr.length)];
const between = (min: number, max: number) => Math.floor(min + rand() * (max - min + 1));
const chance = (p: number) => rand() < p;
const round2 = (n: number) => Math.round(n * 100) / 100;

const TODAY = "2026-11-30";

function addDays(date: string, days: number): string {
  const d = new Date(date + "T12:00:00");
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}
function hoursBetween(start: string, end: string): number {
  const [h1, m1] = start.split(":").map(Number);
  const [h2, m2] = end.split(":").map(Number);
  return (h2 * 60 + m2 - (h1 * 60 + m1)) / 60;
}

// --- Configuration --------------------------------------------------------------------------

const ACCOUNTS = [
  { code: "4-110-SC-410", description: "Location de salles" },
  { code: "4-110-SC-415", description: "Frais de montage et démontage" },
  { code: "4-110-SC-420", description: "Personnel technique et de service" },
  { code: "4-110-SC-430", description: "Location d'équipement" },
  { code: "4-110-SC-440", description: "Frais divers (nettoyage, surveillance)" },
  { code: "4-110-SC-450", description: "Revenus du bar" }
];
const ACC_ROOMS = ACCOUNTS[0].code;
const ACC_SETUP = ACCOUNTS[1].code;
const ACC_STAFF = ACCOUNTS[2].code;
const ACC_EQUIP = ACCOUNTS[3].code;
const ACC_FEES = ACCOUNTS[4].code;
const ACC_BAR = ACCOUNTS[5].code;

// Daily external price per room (the interne price is the room's theoretical value, half of it).
const ROOM_PRICES: Record<string, number> = {
  "room-poly": 450,
  "room-sfb": 1200,
  "room-hall-sfb": 300,
  "room-salon-sfb": 180,
  "room-billetterie": 75,
  "room-pas-perdus": 250,
  "room-cafeteria": 400,
  "room-cantine-jangers": 150,
  "room-cantine-plg": 150,
  "room-piscine": 350,
  "room-gymnase": 500,
  "room-jardin": 200,
  "room-foret": 120,
  "room-piekouagami": 120,
  "room-synthetique": 300,
  "room-club-social": 160,
  "room-halldg": 140
};
const SETUP_FEES: Record<string, number> = { "room-sfb": 250, "room-poly": 100, "room-gymnase": 150 };

const settings = JSON.parse(JSON.stringify(DEFAULT_CONFIG));
settings.theme = "dark";
settings.accounts = ACCOUNTS;
settings.last_backup_date = "";
settings.backup_reminder_days = 7;
settings.tax_rates = settings.tax_rates || { tps: 5, tvq: 9.975 };
settings.rooms.forEach((room: any) => {
  const price = ROOM_PRICES[room.id] ?? 200;
  const grid = room.pricing_grids[0];
  grid.client_types.forEach((ct: any) => {
    ct.gl_account_code = ACC_ROOMS;
  });
  grid.cells.forEach((cell: any) => {
    const ct = grid.client_types.find((c: any) => c.id === cell.client_type_id);
    cell.amount = ct?.name === "Externe" ? price : price / 2;
  });
  if (SETUP_FEES[room.id]) room.setup_fee = SETUP_FEES[room.id];
});
settings.services.forEach((svc: any) => svc.tarifs.forEach((t: any) => (t.gl_account_code = ACC_EQUIP)));

const roomById = (id: string) => settings.rooms.find((r: any) => r.id === id);
const salaryRate = (id: string) => settings.salaries.find((s: any) => s.id === id).rate_versions[0].rate as number;
const serviceById = (id: string) => settings.services.find((s: any) => s.id === id);

// --- Activity templates ---------------------------------------------------------------------

type Template = {
  name: string;
  department: string;
  event_type: string;
  rooms: string[];
  evening: boolean;
  attendees: [number, number];
  days?: [number, number];
  staff?: { salary_id: string; count: number }[];
  services?: string[];
  fee?: { description: string; amount: number };
  bar?: boolean;
};

const EXT = "CLIENT EXTERNE";
const TEMPLATES: Template[] = [
  { name: "Spectacle de fin de session en danse", department: "VIE ÉTUDIANTE (SOPHIE HUPPÉ)", event_type: "spectacle", rooms: ["room-sfb"], evening: true, attendees: [250, 420], days: [1, 2], staff: [{ salary_id: "salary-dt", count: 1 }, { salary_id: "salary-aet", count: 2 }], services: ["service-piano-queue"] },
  { name: "Conférence du BRI sur l'innovation régionale", department: "BRI - BUREAU DE LA RECHERCHE ET DE L'INNOVATION", event_type: "conference", rooms: ["room-poly"], evening: false, attendees: [60, 140], staff: [{ salary_id: "salary-aet", count: 1 }], services: ["service-projecteur-equipement"] },
  { name: "Journée pédagogique des enseignants", department: "DIRECTION DES ÉTUDES (ENSEIGNANTS)", event_type: "pedagogique", rooms: ["room-poly", "room-pas-perdus"], evening: false, attendees: [120, 220], staff: [{ salary_id: "salary-aet", count: 1 }], services: ["service-projecteur-equipement"] },
  { name: "Accueil des nouveaux employés", department: "DRH - DIRECTION DES RESSOURCES HUMAINES", event_type: "pedagogique", rooms: ["room-salon-sfb"], evening: false, attendees: [15, 40], services: ["service-projecteur-equipement"] },
  { name: "Assemblée générale de l'association étudiante", department: "ACEECJ", event_type: "parascolaire", rooms: ["room-cafeteria"], evening: false, attendees: [80, 200], staff: [{ salary_id: "salary-aet", count: 1 }] },
  { name: "Gala de reconnaissance de la Fondation", department: "FONDATION ASSELIN", event_type: "autre", rooms: ["room-pas-perdus", "room-hall-sfb"], evening: true, attendees: [150, 260], staff: [{ salary_id: "salary-hote", count: 3 }, { salary_id: "salary-as", count: 1 }], bar: true },
  { name: "Ciné-club : projection de courts métrages", department: "VIE ÉTUDIANTE (SOPHIE HUPPÉ)", event_type: "diffusion", rooms: ["room-sfb"], evening: true, attendees: [60, 180], staff: [{ salary_id: "salary-aet", count: 1 }], services: ["service-location-projecteur"] },
  { name: "Atelier d'animation pédagogique", department: "ANIMATION PÉDAGOGIQUE (ALEXANDRA  HÉBERT)", event_type: "pedagogique", rooms: ["room-club-social"], evening: false, attendees: [12, 30], services: ["service-projecteur-equipement"] },
  { name: "Réunion du comité de direction élargi", department: "DIRECTION GÉNÉRALE", event_type: "autre", rooms: ["room-halldg"], evening: false, attendees: [10, 25] },
  { name: "Lancement de la campagne de communication", department: "COMMUNICATION", event_type: "conference", rooms: ["room-hall-sfb"], evening: false, attendees: [40, 90], staff: [{ salary_id: "salary-aet", count: 1 }], services: ["service-projecteur-equipement"] },
  { name: "Tournoi interscolaire de volleyball", department: "PARTENARIAT", event_type: "parascolaire", rooms: ["room-gymnase"], evening: false, attendees: [100, 250], days: [1, 2], staff: [{ salary_id: "salary-as", count: 1 }] },
  { name: "Formation en sécurité informatique", department: "DIRECTION DES SERVICES INFORMATIONNELLES", event_type: "pedagogique", rooms: ["room-salon-sfb"], evening: false, attendees: [20, 45], services: ["service-projecteur-equipement"] },
  { name: "Séance d'information du BICQ", department: "BICQ", event_type: "conference", rooms: ["room-poly"], evening: true, attendees: [40, 110], staff: [{ salary_id: "salary-aet", count: 1 }] },
  { name: "Cours de natation pour la communauté", department: "DSATC", event_type: "parascolaire", rooms: ["room-piscine"], evening: true, attendees: [15, 35], days: [2, 4], staff: [{ salary_id: "salary-sauveteur", count: 2 }] },
  // External clients (fictional organizations)
  { name: "Récital de piano — École de musique Les Accords (fictive)", department: EXT, event_type: "spectacle", rooms: ["room-sfb"], evening: true, attendees: [150, 380], staff: [{ salary_id: "salary-dt", count: 1 }, { salary_id: "salary-tc", count: 1 }], services: ["service-piano-queue"], bar: true },
  { name: "Congrès annuel — Association régionale des PME (fictive)", department: EXT, event_type: "conference", rooms: ["room-poly", "room-salon-sfb"], evening: false, attendees: [120, 240], days: [1, 2], staff: [{ salary_id: "salary-tc", count: 1 }, { salary_id: "salary-hote", count: 2 }], services: ["service-projecteur-equipement", "service-location-projecteur"], fee: { description: "Nettoyage supplémentaire", amount: 180 } },
  { name: "Spectacle de danse — Studio Pas de deux (fictif)", department: EXT, event_type: "spectacle", rooms: ["room-sfb", "room-billetterie"], evening: true, attendees: [200, 430], days: [1, 2], staff: [{ salary_id: "salary-dt", count: 1 }, { salary_id: "salary-tc", count: 2 }, { salary_id: "salary-as", count: 1 }] },
  { name: "Réception de mariage Lavoie-Bergeron (fictive)", department: EXT, event_type: "autre", rooms: ["room-pas-perdus"], evening: true, attendees: [90, 160], staff: [{ salary_id: "salary-hote", count: 4 }, { salary_id: "salary-as", count: 1 }], fee: { description: "Surveillance du stationnement", amount: 150 }, bar: true },
  { name: "Compétition de natation — Club Les Dauphins (fictif)", department: EXT, event_type: "parascolaire", rooms: ["room-piscine"], evening: false, attendees: [80, 200], staff: [{ salary_id: "salary-sauveteur", count: 3 }] },
  { name: "Salon de l'emploi régional (fictif)", department: EXT, event_type: "autre", rooms: ["room-gymnase", "room-pas-perdus"], evening: false, attendees: [300, 600], staff: [{ salary_id: "salary-tc", count: 1 }, { salary_id: "salary-as", count: 2 }], fee: { description: "Location de tables et de grilles", amount: 320 } },
  { name: "Assemblée des membres — Coopérative Saguenay Vert (fictive)", department: EXT, event_type: "conference", rooms: ["room-poly"], evening: true, attendees: [50, 130], staff: [{ salary_id: "salary-aet", count: 1 }], services: ["service-projecteur-equipement"] },
  { name: "Tournage publicitaire — Productions Boréales (fictif)", department: EXT, event_type: "diffusion", rooms: ["room-jardin"], evening: false, attendees: [8, 20], staff: [{ salary_id: "salary-as", count: 1 }] }
];

const FIRST = ["Julie", "Marc", "Sophie", "Étienne", "Catherine", "Olivier", "Isabelle", "Mathieu", "Annie", "Simon", "Nadia", "Louis"];
const LAST = ["Tremblay", "Gagnon", "Bouchard", "Côté", "Girard", "Lavoie", "Fortin", "Simard", "Gauthier", "Bergeron", "Pelletier", "Morin"];
const CITIES = ["Jonquière", "Chicoutimi", "Alma", "La Baie"];

// --- Activity generation --------------------------------------------------------------------

let invoiceNo = 2410;
const activities: any[] = [];

function stateFor(dateEnd: string): { state: string; billed_at?: string; completed_at?: string } {
  const daysFromToday = Math.round((new Date(dateEnd).getTime() - new Date(TODAY).getTime()) / 86400000);
  if (daysFromToday < -45) return chance(0.85) ? { state: "terminee" } : { state: "facturee" };
  if (daysFromToday < 0) return pick([{ state: "facturee" }, { state: "facturee" }, { state: "planifiee" }, { state: "terminee" }]);
  if (daysFromToday < 30) return pick([{ state: "planifiee" }, { state: "planifiee" }, { state: "approuvee" }]);
  if (daysFromToday < 90) return pick([{ state: "approuvee" }, { state: "soumise" }, { state: "planifiee" }]);
  return pick([{ state: "soumise" }, { state: "brouillon" }, { state: "brouillon" }]);
}

function buildActivity(n: number, tpl: Template, dateStart: string) {
  const id = `demo-act-${String(n).padStart(3, "0")}`;
  const isExternal = tpl.department === EXT;
  const clientType = isExternal ? "externe" : "interne";
  const nbDays = tpl.days ? between(tpl.days[0], tpl.days[1]) : 1;
  const [start, end] = tpl.evening ? pick([["18:00", "22:00"], ["18:30", "23:00"], ["19:00", "22:30"]]) : pick([["08:30", "12:00"], ["09:00", "16:00"], ["13:00", "16:30"]]);
  const slotDates = Array.from({ length: nbDays }, (_, i) => addDays(dateStart, i));
  const dateEnd = slotDates[slotDates.length - 1];
  const slotHours = hoursBetween(start, end);

  // Amounts per GL account, to build distributions that match the app's subtotal exactly.
  const byAccount: Record<string, number> = {};
  const add = (acc: string, amt: number) => amt > 0 && (byAccount[acc] = round2((byAccount[acc] || 0) + amt));

  const reservations = tpl.rooms.map((roomId, ri) => {
    const room = roomById(roomId);
    const grid = room.pricing_grids[0];
    const ct = grid.client_types.find((c: any) => c.name === (isExternal ? "Externe" : "Interne"));
    const cell = grid.cells.find((c: any) => c.client_type_id === ct.id);
    const param = grid.parameters[0];

    if (isExternal) {
      add(ACC_ROOMS, cell.amount * slotDates.length);
      if (typeof room.setup_fee === "number") add(ACC_SETUP, room.setup_fee);
    }

    // Staff and equipment are attached to the first (main) room.
    const staff =
      ri === 0
        ? (tpl.staff || []).map((s, si) => {
            const hours = slotHours + 1; // one hour of setup/teardown per day
            add(ACC_STAFF, salaryRate(s.salary_id) * hours * s.count * slotDates.length);
            return slotDates.map((d, di) => ({
              id: `${id}-staff-${si}-${di}`,
              salary_id: s.salary_id,
              date: d,
              hours,
              overtime_hours: 0,
              count: s.count,
              tarif_id: "",
              auto_generated: false,
              custom_rate: 0,
              custom_overtime_rate: 0,
              start_time: addMinutes(start, -60),
              end_time: end
            }));
          }).flat()
        : [];

    const services =
      ri === 0
        ? (tpl.services || []).map((svcId, si) => {
            const svc = serviceById(svcId);
            const rate = svc.tarifs[0].rate_versions[0].rate;
            const hours = svc.type === "hourly" ? slotHours : 0;
            add(ACC_EQUIP, svc.type === "hourly" ? rate * hours : rate);
            return { id: `${id}-svc-${si}`, service_id: svcId, count: 1, hours, tarif_id: svc.tarifs[0].id };
          })
        : [];

    const fees = ri === 0 && tpl.fee ? [{ description: tpl.fee.description, amount: tpl.fee.amount, gl_account_code: ACC_FEES }] : [];
    fees.forEach(f => add(ACC_FEES, f.amount));

    return {
      id: `${id}-res-${ri}`,
      room_name: room.name,
      room_other_details: "",
      tariff_id: `${param.id}::${ct.id}`,
      tariff_description: ct.name,
      tariff_amount: cell.amount,
      install: { enabled: false, date: "", start_time: "", end_time: "" },
      dismantle: { enabled: false, date: "", start_time: "", end_time: "" },
      slots: slotDates.map(d => ({ date: d, start_time: start, end_time: end })),
      technical_services: [],
      bar_service: {
        active: !!tpl.bar && ri === 0,
        drink_type: tpl.bar && ri === 0 ? pick(["Avec alcool", "Sans alcool"]) : "",
        service_type: tpl.bar && ri === 0 ? "Service d'hôtesses" : "",
        hostess_count: tpl.bar && ri === 0 ? 2 : 0,
        special_order: ""
      },
      host_duties: { duties: [], other_duty_description: "" },
      staff,
      services,
      fees
    };
  });

  const { state } = stateFor(dateEnd);
  const billed = state === "facturee" || state === "terminee";
  const firstName = pick(FIRST);
  const lastName = pick(LAST);
  const ref = billed ? `RI${String(invoiceNo++).padStart(6, "0")}` : "";

  // Distributions exist once the activity is billed or planned (amounts known and agreed).
  const hasDistributions = billed || state === "planifiee";
  const distributions = hasDistributions
    ? Object.entries(byAccount).map(([account_code, amount]) => ({ account_code, amount, reference: ref, details: "", auto_generated: true }))
    : [];

  const barLines =
    tpl.bar && billed
      ? [{ account_code: ACC_BAR, amount: round2(between(600, 2400) + rand()), receipt_number: `BAR-${between(1000, 9999)}`, payment_method: pick(["Carte", "Comptant"]) }]
      : [];

  const managerCompany = isExternal ? tpl.name.split("—")[1]?.trim() || `Client ${lastName} (fictif)` : "";

  return {
    id,
    name: tpl.name,
    responsable: `${firstName} ${lastName}`,
    responsable_first_name: firstName,
    responsable_last_name: lastName,
    responsable_same_as_manager: !isExternal,
    attendees_count: between(tpl.attendees[0], tpl.attendees[1]),
    date_start: dateStart,
    date_end: dateEnd,
    description: `Activité de démonstration : ${tpl.name.toLowerCase()}.`,
    coba: "",
    activity_manager: isExternal
      ? {
          first_name: firstName,
          last_name: lastName,
          type: "organisme",
          phone: `418-555-${String(between(1000, 9999))}`,
          email: `${firstName}.${lastName}@exemple.ca`.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, ""),
          company_name: managerCompany,
          coba_client_number: `C${between(10000, 99999)}`,
          address: `${between(100, 3999)}, rue Principale`,
          city: pick(CITIES),
          province: "QC",
          postal_code: `G7${pick(["S", "X", "H", "B"])} ${between(1, 9)}${pick(["A", "K", "R"])}${between(1, 9)}`
        }
      : { first_name: firstName, last_name: lastName, type: "employe" },
    client_type: clientType,
    reservations,
    department: tpl.department,
    event_type: tpl.event_type,
    event_type_other: "",
    distributions,
    state,
    billed_at: billed ? addDays(dateEnd, between(3, 12)) : "",
    completed_at: state === "terminee" ? addDays(dateEnd, between(20, 40)) : "",
    notes: "Donnée fictive (jeu de démonstration).",
    planning_tasks: [
      { id: `${id}-task-1`, description: "Créer un dossier sur le serveur", completed: state !== "brouillon", date_due: addDays(dateStart, -30) },
      { id: `${id}-task-2`, description: "Confirmer les besoins techniques", completed: billed || state === "planifiee", date_due: addDays(dateStart, -7) }
    ],
    tax_overrides: null,
    non_taxable: false,
    deleted: false,
    bar_revenue_lines: barLines,
    bar_revenue_manually_enabled: barLines.length > 0
  };
}

function addMinutes(time: string, minutes: number): string {
  const [h, m] = time.split(":").map(Number);
  const total = h * 60 + m + minutes;
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}

// About 3–5 activities per month, from July 2025 (start of fiscal year 2025-2026) to May 2027.
let n = 1;
for (let month = new Date("2025-07-01T12:00:00"); month < new Date("2027-06-01T12:00:00"); month.setMonth(month.getMonth() + 1)) {
  const isSummer = month.getMonth() === 6 || month.getMonth() === 7;
  const count = isSummer ? between(1, 2) : between(3, 5);
  for (let i = 0; i < count; i++) {
    const day = between(1, 26);
    const date = new Date(month.getFullYear(), month.getMonth(), day, 12);
    // Activities are rarely on Sunday: move them to Monday.
    if (date.getDay() === 0) date.setDate(date.getDate() + 1);
    const dateStr = date.toISOString().slice(0, 10);
    // External rentals make up about a third of the activity.
    const pool = chance(0.35) ? TEMPLATES.filter(t => t.department === EXT) : TEMPLATES.filter(t => t.department !== EXT);
    activities.push(buildActivity(n++, pick(pool), dateStr));
  }
}
activities.sort((a, b) => a.date_start.localeCompare(b.date_start));

const backup = {
  schema_version: 1,
  settings,
  activities,
  favorites: [],
  selected_year: "2026-2027",
  selected_quarters: [1, 2, 3, 4]
};

mkdirSync("demo", { recursive: true });
writeFileSync("demo/donnees-fictives.json", JSON.stringify(backup, null, 2));

const byState: Record<string, number> = {};
activities.forEach(a => (byState[a.state] = (byState[a.state] || 0) + 1));
console.log(`${activities.length} activités fictives écrites dans demo/donnees-fictives.json`);
console.log("Par état :", byState);
console.log("Externes :", activities.filter(a => a.client_type === "externe").length, "· Internes :", activities.filter(a => a.client_type === "interne").length);
