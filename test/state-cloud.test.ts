// state.ts with a cloud backend installed: what the app does with the data a (fake) Firestore
// adapter returns, and how colleagues' changes are merged into appState.
import test from "node:test";
import assert from "node:assert/strict";
import "./dom-mock.ts";
import "./indexeddb-mock.ts";

(globalThis as any).localStorage = {
  store: {} as Record<string, string>,
  getItem(key: string) {
    return this.store[key] || null;
  },
  setItem(key: string, value: string) {
    this.store[key] = String(value);
  },
  removeItem(key: string) {
    delete this.store[key];
  },
  clear() {
    this.store = {};
  }
};

import {
  appState,
  loadDatabase,
  EmptyCloudDatabaseError,
  saveDatabase,
  setCloudAdapter,
  isCloudMode,
  wasCloudDatabaseEmptyOnLoad,
  applyRemoteActivities,
  applyRemoteSettings,
  resolveLocalIdCollision,
  cloudShouldSkipActivity,
  setLocalActivityRenamer
} from "../src/state/state.ts";
import type { CloudAdapter } from "../src/state/db.ts";
import { activitiesState } from "../src/activities-dom/activities-table-state.ts";

function fakeAdapter(load: () => Promise<any>) {
  const saved: any[] = [];
  const adapter: CloudAdapter = {
    loadAppState: load,
    saveAppState: async state => {
      saved.push(JSON.parse(JSON.stringify(state)));
    },
    getReconDecisions: async () => [],
    saveReconDecision: async () => {},
    deleteReconDecision: async () => {},
    addActivityVersion: async () => {},
    getActivityVersions: async () => [],
    pruneActivityVersions: async () => {},
    clearAllActivityVersions: async () => {}
  };
  return { adapter, saved };
}

const activity = (id: string, name: string, extra: Record<string, unknown> = {}) => ({ id, name, state: "soumission", ...extra });

test.after(() => setCloudAdapter(null));

test("cloud load: a failure propagates and nothing is seeded over the team's data", async () => {
  const { adapter, saved } = fakeAdapter(async () => {
    throw new Error("permission-denied");
  });
  setCloudAdapter(adapter);
  assert.equal(isCloudMode(), true);
  await assert.rejects(loadDatabase(), /permission-denied/);
  assert.equal(saved.length, 0, "no write after a failed load");
});

test("cloud load: the server's data fills appState and is not written back", async () => {
  const { adapter, saved } = fakeAdapter(async () => ({
    schema_version: 1,
    settings: { theme: "light", rooms: [], departments: [], accounts: [], backup_reminder_days: 7 },
    activities: [activity("2627-001", "Concert"), { name: "no id" }],
    favorites: ["2627-001"],
    selected_year: "2026-2027",
    selected_quarters: [1, 2]
  }));
  setCloudAdapter(adapter);
  await loadDatabase();
  assert.deepEqual(
    appState.activities.map(a => a.id),
    ["2627-001"]
  );
  assert.equal(appState.settings.theme, "light");
  assert.deepEqual(appState.favorites, ["2627-001"]);
  assert.equal(appState.selected_year, "2026-2027");
  assert.equal(saved.length, 0);
  assert.equal(wasCloudDatabaseEmptyOnLoad(), false);
});

test("cloud load: an empty server is seeded once with the defaults and flagged", async () => {
  const { adapter, saved } = fakeAdapter(async () => null);
  setCloudAdapter(adapter);
  await loadDatabase();
  assert.equal(saved.length, 1);
  assert.deepEqual(saved[0].activities, []);
  assert.ok(saved[0].settings.rooms.length > 0, "default rooms written");
  assert.equal(wasCloudDatabaseEmptyOnLoad(), true);
});

test("saveDatabase goes through the cloud adapter", async () => {
  const { adapter, saved } = fakeAdapter(async () => null);
  setCloudAdapter(adapter);
  appState.activities = [activity("2627-010", "Gala")] as any;
  assert.equal(await saveDatabase(), true);
  assert.equal(saved.length, 1);
  assert.equal(saved[0].activities[0].id, "2627-010");
});

test("applyRemoteActivities merges colleagues' changes in place and drops deleted favorites", () => {
  appState.activities = [activity("2627-001", "A"), activity("2627-002", "B")] as any;
  appState.favorites = ["2627-002"];
  applyRemoteActivities(
    [
      { type: "upsert", id: "2627-001", data: activity("2627-001", "A modified") },
      { type: "upsert", id: "2627-003", data: activity("2627-003", "C") },
      { type: "remove", id: "2627-002" }
    ],
    new Set(["2627-003"])
  );
  assert.deepEqual(
    appState.activities.map(a => `${a.id}:${a.name}`),
    ["2627-001:A modified", "2627-003:C"]
  );
  assert.deepEqual(appState.favorites, []);
});

test("applyRemoteActivities renumbers a local activity whose number a colleague used first", () => {
  const renamed: string[][] = [];
  setLocalActivityRenamer((oldId, newId) => renamed.push([oldId, newId]));
  appState.activities = [activity("2627-003", "Mine"), activity("2627-001", "Other")] as any;
  appState.favorites = ["2627-003"];
  applyRemoteActivities([{ type: "upsert", id: "2627-003", data: activity("2627-003", "Theirs") }], new Set(["2627-003"]));
  assert.deepEqual(
    appState.activities.map(a => `${a.id}:${a.name}`),
    ["2627-004:Mine", "2627-001:Other", "2627-003:Theirs"]
  );
  assert.deepEqual(renamed, [["2627-003", "2627-004"]]);
  assert.deepEqual(appState.favorites, ["2627-004"]);
  setLocalActivityRenamer(null);
});

test("applyRemoteActivities does not renumber when the remote copy is our own write", () => {
  appState.activities = [activity("2627-005", "Same")] as any;
  applyRemoteActivities([{ type: "upsert", id: "2627-005", data: activity("2627-005", "Same") }], new Set(["2627-005"]));
  assert.deepEqual(
    appState.activities.map(a => a.id),
    ["2627-005"]
  );
});

test("resolveLocalIdCollision gives ours the next number and shows theirs", () => {
  appState.activities = [activity("2627-007", "Mine")] as any;
  const newId = resolveLocalIdCollision("2627-007", activity("2627-007", "Theirs"));
  assert.equal(newId, "2627-008");
  assert.deepEqual(
    appState.activities.map(a => `${a.id}:${a.name}`),
    ["2627-008:Mine", "2627-007:Theirs"]
  );
});

test("applyRemoteSettings replaces the shared settings but keeps this user's theme", () => {
  appState.settings.theme = "light";
  applyRemoteSettings({ theme: "dark", rooms: [{ name: "Salle A" }], backup_reminder_days: 3 });
  assert.equal(appState.settings.theme, "light");
  assert.deepEqual(appState.settings.rooms, [{ name: "Salle A" }]);
  assert.equal(appState.settings.backup_reminder_days, 3);
});

test("cloudShouldSkipActivity keeps only the activity being drafted local", () => {
  activitiesState.draftActivityId = "2627-009";
  assert.equal(cloudShouldSkipActivity({ id: "2627-009" }), true);
  assert.equal(cloudShouldSkipActivity({ id: "2627-001" }), false);
  activitiesState.draftActivityId = null;
});

test("empty team database: nothing is written until the user chooses, then this browser's data can be copied", async () => {
  setCloudAdapter(null);
  appState.activities = [activity("2627-001", "Locale"), activity("2627-002", "Supprimée", { deleted: true })] as any;
  await saveDatabase();

  const { adapter, saved } = fakeAdapter(async () => null);
  setCloudAdapter(adapter);
  await assert.rejects(loadDatabase({ emptyCloud: "ask" }), (e: unknown) => e instanceof EmptyCloudDatabaseError && e.localActivityCount === 1);
  assert.equal(saved.length, 0);

  await loadDatabase({ emptyCloud: "copy" });
  assert.deepEqual(saved.at(-1).activities.map((a: any) => a.id), ["2627-001", "2627-002"]);
});
