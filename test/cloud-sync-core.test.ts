import test from "node:test";
import assert from "node:assert/strict";
import {
  stableStringify,
  toFirestoreData,
  findNestedArrayPath,
  splitSettings,
  changedSettingsKeys,
  snapshotSettings,
  diffActivities,
  mergeRemoteActivities,
  encodeDocId,
  decodeDocId,
  chunk,
  nextSequentialId
} from "../src/state/cloud-sync-core.ts";

test("stableStringify ignores key order and drops undefined, like JSON", () => {
  assert.equal(stableStringify({ b: 1, a: { d: 2, c: [3, { f: 4, e: 5 }] } }), stableStringify({ a: { c: [3, { e: 5, f: 4 }], d: 2 }, b: 1 }));
  assert.equal(stableStringify({ a: undefined, b: 1 }), '{"b":1}');
  assert.equal(stableStringify([undefined, 1]), "[null,1]");
  assert.equal(stableStringify(undefined), "null");
});

test("toFirestoreData returns a plain copy without undefined values", () => {
  const source = { a: 1, b: undefined, c: { d: NaN } };
  const copy = toFirestoreData(source);
  assert.deepEqual(copy, { a: 1, c: { d: null } });
  assert.notEqual(copy, source);
});

test("findNestedArrayPath points at the first array directly inside an array", () => {
  assert.equal(findNestedArrayPath({ a: [1, 2], b: { c: [{ d: [1] }] } }), null);
  assert.equal(findNestedArrayPath({ reservations: [{ matrix: [[1], [2]] }] }), "reservations[0].matrix[0]");
  assert.equal(findNestedArrayPath([[1]]), "[0]");
});

test("splitSettings keeps the theme per user and everything else shared", () => {
  const { shared, perUser } = splitSettings({ theme: "light", rooms: [{ name: "A" }], tax_rates: { tps: 5 } });
  assert.deepEqual(perUser, { theme: "light" });
  assert.deepEqual(Object.keys(shared).sort(), ["rooms", "tax_rates"]);
  assert.deepEqual(splitSettings(null), { shared: {}, perUser: {} });
});

test("changedSettingsKeys lists changed, added and removed keys only", () => {
  const synced = snapshotSettings({ rooms: [{ name: "A" }], accounts: [{ code: "1" }], gone: true });
  const keys = changedSettingsKeys({ rooms: [{ name: "A" }], accounts: [{ code: "2" }], added: 1 }, synced);
  assert.deepEqual(keys, ["accounts", "added", "gone"]);
  assert.deepEqual(changedSettingsKeys({ rooms: [{ name: "A" }] }, snapshotSettings({ rooms: [{ name: "A" }] })), []);
});

test("diffActivities writes only new or changed activities and deletes vanished ones", () => {
  const synced = new Map([
    ["1", stableStringify({ id: "1", name: "Same" })],
    ["2", stableStringify({ id: "2", name: "Old" })],
    ["3", stableStringify({ id: "3", name: "Deleted" })]
  ]);
  const diff = diffActivities(
    [
      { name: "Same", id: "1" },
      { id: "2", name: "New name" },
      { id: "4", name: "Created" }
    ],
    synced
  );
  assert.deepEqual(
    diff.upserts.map(u => u.id),
    ["2", "4"]
  );
  assert.deepEqual(diff.deletes, ["3"]);
});

test("diffActivities keeps skipped activities local without deleting their stored copy", () => {
  const synced = new Map([["draft", stableStringify({ id: "draft", name: "v1" })]]);
  const diff = diffActivities([{ id: "draft", name: "v2" }], synced, act => act.id === "draft");
  assert.deepEqual(diff, { upserts: [], deletes: [] });
});

test("diffActivities persists only the first of two activities sharing an id", () => {
  const diff = diffActivities(
    [
      { id: "1", name: "First" },
      { id: "1", name: "Second" }
    ],
    new Map()
  );
  assert.equal(diff.upserts.length, 1);
  assert.equal(diff.upserts[0].activity.name, "First");
});

test("mergeRemoteActivities replaces in place, appends, removes and ignores echoes", () => {
  const current = [
    { id: "1", name: "A" },
    { id: "2", name: "B" },
    { id: "3", name: "C" }
  ];
  const result = mergeRemoteActivities(current, [
    { type: "upsert", id: "2", data: { id: "2", name: "B modified" } },
    { type: "upsert", id: "4", data: { id: "4", name: "D" } },
    { type: "remove", id: "1" },
    { type: "upsert", id: "3", data: { name: "C", id: "3" } },
    { type: "remove", id: "unknown" }
  ]);
  assert.deepEqual(
    result.activities.map(a => `${a.id}:${a.name}`),
    ["2:B modified", "3:C", "4:D"]
  );
  assert.deepEqual(result.changedIds, ["2", "4"]);
  assert.deepEqual(result.removedIds, ["1"]);
  assert.equal(current.length, 3, "input array not mutated");
});

test("encodeDocId produces valid Firestore ids that decode back to the key", () => {
  const keys = ["4100-000||FACT/2026.01", ".", "..", "__name__", "", "a b é", "%00"];
  keys.forEach(key => {
    const id = encodeDocId(key);
    assert.ok(!id.includes("/"), `${id} has no slash`);
    assert.ok(id !== "." && id !== ".." && id.length > 0, `${id} is not reserved`);
    assert.ok(!/^__.*__$/.test(id), `${id} does not look like __x__`);
    assert.equal(decodeDocId(id), key);
  });
  assert.equal(encodeDocId("2627-015"), "2627-015");
});

test("chunk splits into groups of the given size", () => {
  assert.deepEqual(chunk([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]]);
  assert.deepEqual(chunk([], 3), []);
});

test("nextSequentialId continues after the highest number of the same prefix", () => {
  assert.equal(nextSequentialId("2627", ["2627-001", "2627-007", "2526-020", "EST-2627-099", "2627-abc"]), "2627-008");
  assert.equal(nextSequentialId("2627", []), "2627-001");
  assert.equal(nextSequentialId("EST.26", ["EST.26-002", "ESTX26-050"]), "EST.26-003");
  assert.equal(nextSequentialId("2627", ["2627-999"]), "2627-1000");
});
