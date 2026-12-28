const { test } = require("node:test");
const assert = require("node:assert/strict");
const planner = require("../planner.js");
const { opportunities } = require("../opportunities.json");

const legacy = "radarhk_saved_ids_v1", key = "radarhk_applications_v1:/opportunities.json";
const sample = { ...planner.blank("student-1"), stage: "checked", school: "浸大（HKBU）", note: "先問學系\n睇截止日期 🔎" };
const list = (...items) => new Map(items.map(row => [row.id, row]));
const file = JSON.parse(planner.encode(list(sample)));

function memory(saved = []) {
  const data = new Map([[legacy, JSON.stringify(saved)]]);
  return {
    data, getItem(id) { return data.get(id) ?? null; },
    setItem(id, value) { data.set(id, value); }
  };
}
const open = store => planner.open(() => store, key, legacy);

test("all existing bookmark IDs migrate without a startup write, including unlisted IDs", () => {
  const ids = [...opportunities.map(row => row.id), "previous-year", "previous-year"];
  const storage = memory(ids);
  const initial = open(storage);
  assert.equal(initial.problem, "");
  assert.equal(storage.data.has(key), false);
  assert.deepEqual([...initial.entries.keys()], [...new Set(ids)]);
  for (const row of initial.entries.values()) assert.ok(planner.untouched(row));
  const edited = new Map(initial.entries);
  edited.set(ids[0], { ...sample, id: ids[0] });
  assert.equal(initial.write(edited), "");
  assert.equal(storage.getItem(legacy), JSON.stringify(ids));
  assert.deepEqual(open(storage).entries, edited);
  assert.equal(initial.write(new Map()), "");
  assert.equal(open(storage).entries.size, 0, "empty new list must not resurrect old bookmarks");
});

test("every published school can be saved by label and maximum-size notes still fit a backup", () => {
  for (const item of opportunities) {
    for (const campus of item.campusExamples || []) {
      const entry = list({ ...sample, id: item.id, school: campus.label });
      assert.deepEqual(planner.decode(planner.encode(entry)), entry);
    }
  }
  const full = list(...Array.from({ length: 500 }, (_, i) => ({
    id: String(i).padStart(128, "a"), stage: "preparing", school: "校".repeat(120), note: "\u0001".repeat(500)
  })));
  const file = planner.encode(full);
  assert.ok(Buffer.byteLength(file) <= planner.maxBytes);
  assert.deepEqual(planner.decode(file), full);
});

test("versioned backup keeps literal text but copies no source, feed, deadline or preferences", () => {
  const entries = list(...Object.keys(planner.stages).map((stage, i) =>
    ({ ...sample, stage, id: "id-" + i, note: '<img src="x"> & "文本"\n' + sample.note })));
  const raw = planner.encode(entries);
  assert.deepEqual(planner.decode(raw), entries);
  assert.deepEqual(Object.keys(JSON.parse(raw)).sort(), ["format", "items", "version"]);
  for (const row of JSON.parse(raw).items) assert.deepEqual(Object.keys(row).sort(), ["id", "note", "school", "stage"]);
  assert.doesNotMatch(raw, /https:|deadline|verifiedOn|radarhk_prefs/);
});

test("invalid, unsupported and duplicate imports are rejected as a whole", () => {
  for (const raw of ["{", "[]", "null", '"data"', " ".repeat(planner.maxBytes + 1)]) {
    assert.throws(() => planner.decode(raw));
  }
  for (const change of [
    { format: "something-else" }, { version: "1" }, { version: 2 }, { extra: true }, { items: [sample, sample] },
    { items: Array.from({ length: 501 }, (_, i) => planner.blank("id-" + i)) },
    { items: null }, { items: [null] }
  ]) assert.throws(() => planner.decode(JSON.stringify({ ...file, ...change })), TypeError);
  for (const change of [
    { id: '__proto__' }, { id: '<b>bad</b>' }, { id: 1 }, { id: "x".repeat(129) },
    { stage: "constructor" }, { stage: "confirmed" }, { stage: {} }, { note: "a".repeat(501) },
    { note: ["array"] }, { note: null }, { note: "\0" }, { school: "<b>\u202e" }, { school: 1 },
    { url: "https://example.edu" }, { deadline: "2027-02-28" }
  ]) {
    const input = JSON.stringify({ ...file, items: [sample, { ...sample, id: "b", ...change }] });
    assert.throws(() => planner.decode(input), TypeError);
  }
});

test("merge adds or fills blank records and never overwrites notes, school or progress", () => {
  const initial = list(sample, planner.blank("blank"), { ...planner.blank("one"), note: "personal" },
    { ...planner.blank("two"), school: "THEi" }, { ...planner.blank("three"), stage: "preparing" });
  const incoming = list(...[...initial.keys(), "missing"].map(id => ({ ...sample, id, stage: "applied" })));
  const previous = planner.encode(initial);
  const { entries, added, filled, kept } = planner.merge(initial, incoming);
  assert.deepEqual([added, filled, kept], [1, 1, 4]);
  assert.equal(entries.get("blank").stage, "applied");
  assert.equal(entries.get("missing").stage, "applied");
  for (const id of [sample.id, "one", "two", "three"]) assert.deepEqual(entries.get(id), initial.get(id));
  assert.equal(planner.encode(initial), previous);
  const repeated = planner.merge(entries, incoming);
  assert.deepEqual(repeated.entries, entries);
  assert.equal(repeated.added + repeated.filled, 0);
  const full = list(...Array.from({ length: 500 }, (_, i) => planner.blank("application-" + i)));
  assert.throws(() => planner.merge(full, incoming), TypeError);
  assert.equal(full.size, 500);
});

test("invalid legacy records, corrupted storage and newer file formats cannot be overwritten", () => {
  for (const [name, raw] of [[legacy, '["valid",1]'], [legacy, "{"], [key, "{"],
    [key, JSON.stringify({ ...file, version: 2 })]]) {
    const storage = memory();
    storage.data.set(name, raw);
    const original = new Map(storage.data);
    const model = open(storage);
    assert.equal(model.problem, "unreadable");
    assert.equal(model.write(list(sample)), "unreadable");
    assert.deepEqual(storage.data, original);
  }
});

test("stale tabs, quota errors and disabled storage preserve the last recoverable copy", () => {
  const storage = memory(["old"]);
  const earlier = open(storage), stale = open(storage);
  const edited = list(sample);
  assert.equal(earlier.write(edited), "");
  assert.equal(stale.write(new Map()), "changed");
  assert.deepEqual(open(storage).entries, edited);
  const newer = open(storage);
  assert.equal(earlier.write(list({ ...sample, note: "newer" })), "");
  assert.equal(newer.write(edited), "changed");
  const last = storage.getItem(key);
  const blocked = open(storage);
  storage.setItem = () => { throw new Error("Quota exceeded"); };
  assert.equal(blocked.write(edited), "temporary");
  assert.equal(storage.getItem(key), last);
  assert.equal(planner.open(() => { throw new Error("Private mode"); }, key, legacy).write(edited), "temporary");
  const oldStorage = memory(["old"]);
  const openOld = open(oldStorage);
  oldStorage.data.set(legacy, '["different"]');
  assert.equal(openOld.write(edited), "changed");
  assert.equal(oldStorage.data.has(key), false);
});
