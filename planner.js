// Private application records contain no copies of deadlines, URLs or public feed data.
const RadarPlanner = (() => {
  const stages = Object.freeze({
    saved: "待查資格", checked: "已查資格", preparing: "準備文件中", applied: "已自行申請"
  });
  const format = "radarhk-applications";
  const maxBytes = 2 * 1024 * 1024;
  const maxItems = 500;
  const validId = id => typeof id === "string" && /^[a-z0-9][a-z0-9_-]{0,127}$/i.test(id);
  const exactKeys = (value, keys) => value && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
  const blank = id => ({ id, stage: "saved", school: "", note: "" });
  const untouched = row => row.stage === "saved" && !row.school && !row.note;

  function validate(items) {
    if (!Array.isArray(items) || items.length > maxItems) throw new TypeError("Invalid list size");
    const seen = new Set();
    for (const row of items) {
      if (!exactKeys(row, ["id", "stage", "school", "note"]) || !validId(row.id) || seen.has(row.id) ||
          typeof row.stage !== "string" || !Object.hasOwn(stages, row.stage) ||
          typeof row.school !== "string" || row.school.length > 120 || /[\p{Cc}\p{Cf}]/u.test(row.school) ||
          typeof row.note !== "string" || row.note.length > 500 || row.note.includes("\0")) {
        throw new TypeError("Invalid application record");
      }
      seen.add(row.id);
    }
  }

  function encode(entries) {
    const items = [...entries.values()];
    validate(items);
    return JSON.stringify({ format, version: 1, items });
  }

  function decode(raw) {
    if (typeof raw !== "string" || raw.length > maxBytes) throw new TypeError("Invalid backup");
    const data = JSON.parse(raw);
    if (!exactKeys(data, ["format", "version", "items"]) || data.format !== format || data.version !== 1) {
      throw new TypeError("Unsupported backup");
    }
    validate(data.items);
    return new Map(data.items.map(row => [row.id, row]));
  }

  function fromLegacy(raw) {
    const ids = JSON.parse(raw);
    if (!Array.isArray(ids) || !ids.every(validId)) throw new TypeError("Invalid old bookmarks");
    const unique = new Set(ids);
    if (unique.size > maxItems) throw new TypeError("Too many old bookmarks");
    return new Map([...unique].map(id => [id, blank(id)]));
  }

  // A restore can add missing IDs and fill untouched bookmarks. It cannot replace personal work.
  function merge(current, incoming) {
    const entries = new Map(current);
    let added = 0, filled = 0, kept = 0;
    for (const [id, row] of incoming) {
      if (!current.has(id)) added++;
      else if (untouched(current.get(id)) && !untouched(row)) filled++;
      else {
        kept++;
        continue;
      }
      entries.set(id, row);
    }
    validate([...entries.values()]);
    return { entries, added, filled, kept };
  }

  // Keep the old bookmark array intact. Write only after a deliberate user action.
  function open(getStorage, key, oldKey) {
    let storage, original, legacy, problem = "";
    let entries = new Map();
    try {
      storage = getStorage();
      original = storage.getItem(key);
      if (original === null) legacy = storage.getItem(oldKey);
    } catch {
      problem = "temporary";
    }
    if (!problem) {
      try {
        if (original !== null) entries = decode(original);
        else if (legacy !== null) entries = fromLegacy(legacy);
      } catch {
        problem = "unreadable";
      }
    }

    function write(next) {
      const raw = encode(next);
      if (problem) return problem;
      try {
        // A stale tab must not silently replace a more recent copy.
        if (storage.getItem(key) !== original || (original === null && storage.getItem(oldKey) !== legacy)) {
          problem = "changed";
          return problem;
        }
        storage.setItem(key, raw);
        original = raw;
        return "";
      } catch {
        return "temporary";
      }
    }
    return { entries, problem, write };
  }

  return { stages, maxBytes, blank, untouched, encode, decode, fromLegacy, merge, open };
})();

if (typeof module !== "undefined") module.exports = RadarPlanner;
