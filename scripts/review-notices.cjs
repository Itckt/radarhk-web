// A dated, human-maintained reference, independent of the proposed feed.
// Never infer eligibility from these fragments or turn a date-only notice into an instant.
const { isDeepStrictEqual } = require("node:util");
const { validDate, validSource } = require("../feed.js");
const { hongKongClock } = require("../deadlines.js");

const kinds = {
  organizer: "主辦方截止", nomination: "大學交提名", "by-school": "按校申請",
  campus: "校內截止", contact: "最遲聯絡日", unknown: "日期待確認"
};
const key = (id, campus) => JSON.stringify([id, campus ?? null]);
const text = s => typeof s === "string" && Boolean(s.trim());
const strings = list => Array.isArray(list) && list.every(text);
const fields = new Set(["id", "campus", "url", "secondaryUrl", "verifiedOn", "kind",
  "deadline", "terms", "noteTerms", "sourceTerms", "opensOn", "years", "recommend"]);

// Offset is mandatory on instants. A bare time, -00:00 (unknown offset) and impossible
// dates must never be silently reinterpreted in the maintainer's device time zone.
function asHongKong(value) {
  if (value === null) return null;
  if (typeof value !== "string") throw new Error("期限需要日期、帶時區時刻或 null");
  if (validDate(value)) return value;
  const parts = /^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):[0-5]\d(Z|[+-](?:(?:0\d|1[0-3]):[0-5]\d|14:00))$/.exec(value);
  if (!parts || !validDate(parts[1]) || parts[3] === "-00:00") {
    throw new Error("時刻要有有效日期同明確時區，例如 2027-02-28T23:59Z 或 2027-03-01T07:59+08:00");
  }
  const local = hongKongClock(new Date(value));
  return local.day + "T" + local.time;
}

function evidenceIndex(input, today) {
  if (input?.version !== 1 || !Array.isArray(input.notices) || Object.keys(input).length !== 2) {
    throw new Error("核對紀錄需要 version 1 同 notices 陣列");
  }
  const notices = new Map();
  for (const [index, ref] of input.notices.entries()) {
    const where = "notices[" + index + "] ";
    const school = ["contact", "campus"].includes(ref?.kind);
    if (!text(ref?.id) || !/^[a-z0-9][a-z0-9_-]*$/i.test(ref.id) ||
        !text(ref.kind) || !Object.hasOwn(kinds, ref.kind) ||
        Object.keys(ref).some(field => !fields.has(field)) ||
        (school ? !text(ref.campus) : ref.campus !== undefined) ||
        !validSource(ref.url) || (ref.secondaryUrl !== undefined && !validSource(ref.secondaryUrl)) ||
        !validDate(ref.verifiedOn) || ref.verifiedOn > today ||
        (ref.opensOn !== undefined && (!validDate(ref.opensOn) || ref.kind !== "organizer")) ||
        (ref.recommend !== undefined && typeof ref.recommend !== "boolean") ||
        ["years", "terms", "noteTerms", "sourceTerms"].some(k => ref[k] !== undefined && !strings(ref[k]))) {
      throw new Error(where + "編號、欄位、院校、來源或核對日期無效");
    }
    if (["by-school", "unknown"].includes(ref.kind) ? ref.deadline !== null :
        ref.deadline === null && ref.kind !== "campus") throw new Error(where + "期限種類同日期不符");
    const name = key(ref.id, ref.campus);
    if (notices.has(name)) throw new Error(where + "同一編號及院校有重複紀錄");
    let local;
    try {
      local = asHongKong(ref.deadline);
    } catch (error) {
      throw new Error(where + error.message);
    }
    if (ref.opensOn && ref.opensOn > local.slice(0, 10)) throw new Error(where + "開放日遲過截止日");
    notices.set(name, { ...ref, local });
  }
  return notices;
}

function kindOf(row, campus) {
  if (campus) return row.contactBy ? "contact" : "campus";
  return row.deadlineType === "campus" ? "by-school" : row.deadlineType || "organizer";
}
function when(row) {
  return row.deadline ? row.deadline + (row.deadlineTime ? "T" + row.deadlineTime : "") : null;
}
function label(id, campus) {
  return id + (campus ? " · " + campus : "");
}
function dateLabel(row, campus) {
  const kind = kindOf(row, campus);
  return kinds[kind] + (row.deadline ? " " + row.deadline +
    (row.deadlineTime ? " " + row.deadlineTime : "（未列時刻）") : campus ? " · 日期待確認" : "");
}

// Do not accept a numeric prefix as evidence, e.g. 3.7 in 3.79 or 4 people in 14.
function hasPhrase(value, term) {
  const content = (value || "").normalize("NFKC");
  const phrase = term.normalize("NFKC");
  const digit = ch => /^[0-9]$/.test(ch);
  for (let start = content.indexOf(phrase); start >= 0; start = content.indexOf(phrase, start + 1)) {
    const end = start + phrase.length;
    const left = digit(content[start - 1]) || (content[start - 1] === "." && digit(content[start - 2]));
    const right = digit(content[end]) || (content[end] === "." && digit(content[end + 1]));
    if (!(digit(phrase[0]) && left) && !(digit(phrase.at(-1)) && right)) return true;
  }
  return false;
}

function compareEvidence(items, evidence, flag) {
  const left = new Map(evidence);
  const count = { supplied: left.size, matched: 0, conflicts: 0, missing: 0, unused: 0 };
  function check(id, row, campus) {
    const address = key(id, campus);
    const ref = left.get(address);
    const name = label(id, campus);
    if (!ref) {
      count.missing++;
      flag("missing", name, "未有相同編號及院校嘅核對紀錄，請人手查公告");
      return;
    }
    left.delete(address);
    if (!ref.terms?.length) flag("coverage", name, "核對紀錄未列資格或程序字句，呢部分未能比較。請查原公告");
    let discrepancy = false;
    const mark = (code, message) => {
      discrepancy = true;
      flag(code, name, message + "〔核對紀錄 " + ref.verifiedOn + "〕");
    };
    if (ref.url !== row.url) mark("source", "來源不同　" + ref.url + " → " + (row.url || "待補"));
    if (ref.secondaryUrl !== row.extraSource?.url) mark("source", "補充來源不同　" +
      (ref.secondaryUrl || "無") + " → " + (row.extraSource?.url || "無"));
    if (ref.verifiedOn !== row.verifiedOn) mark("verification", "公告核對日期不同　" +
      ref.verifiedOn + " → " + (row.verifiedOn || "未列"));
    const kind = kindOf(row, campus);
    if (ref.kind !== kind) mark("kind", "期限性質不同　" + kinds[ref.kind] + " → " + kinds[kind]);
    if (ref.local !== when(row)) {
      const converted = ref.local?.includes("T") ? " → 香港 " + ref.local.replace("T", " ") : "";
      mark("deadline", "期限或時區不同　原紀錄 " + (ref.deadline || "冇統一確實日期") + converted +
        "，草稿 " + dateLabel(row, campus));
    }
    for (const field of ["opensOn", "years", "recommend"]) {
      if (ref[field] !== undefined && !isDeepStrictEqual(ref[field], row[field])) {
        mark(field, field + " 不同　" + JSON.stringify(ref[field]) + " → " + (JSON.stringify(row[field]) ?? "未列"));
      }
    }
    // A missing fragment is a prompt to check wording, never an eligibility decision.
    for (const [field, value, code] of [
      ["terms", campus ? row.detail : row.eligibility, "eligibility"],
      ["noteTerms", row.deadlineNote, "deadlineNote"], ["sourceTerms", row.sourceNote, "sourceNote"]
    ]) {
      const missing = ref[field]?.filter(term => !hasPhrase(value, term));
      if (missing?.length) mark(code, (code === "eligibility" ? "資格／程序" : code) +
        " 未見原有字句「" + missing.join("」、「") + "」，請核對原文");
    }
    if (discrepancy) count.conflicts++;
    else count.matched++;
  }
  for (const row of items) {
    check(row.id, row);
    for (const campus of row.campusExamples || []) check(row.id, campus, campus.label);
  }
  for (const ref of left.values()) {
    count.unused++;
    flag("unused", label(ref.id, ref.campus), "核對紀錄喺草稿冇對應項目，請核實移除、改名或編號變動");
  }
  return count;
}

module.exports = { evidenceIndex, compareEvidence, label, dateLabel };
