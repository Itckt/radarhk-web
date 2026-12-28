// Explicit, read-only review of a proposed file. No network, subprocess or write APIs.
const path = require("node:path");
const { parseArgs, isDeepStrictEqual } = require("node:util");
const { hongKongClock, daysUntil, hasPassed, status } = require("../deadlines.js");
const { validDate } = require("../feed.js");
const { evidenceIndex, compareEvidence, label, dateLabel } = require("./review-notices.cjs");

const help = [
  "快速檢查　node scripts/check-feed.cjs [草稿.json 或 -]",
  "離線審閱　node scripts/check-feed.cjs --review [草稿.json 或 -]",
  "  --base 檔案       比較起點，預設為專案嘅 opportunities.json",
  "  --evidence 檔案   人手核對紀錄，預設為 scripts/notice-evidence.json",
  "  --at 日期T時間    模擬香港時間，例如 2026-12-28T12:00",
  "  --json            輸出相同結果嘅 JSON 版本",
  "冇指定草稿時審閱專案清單。只讀本機資料，唔會代判資格、寫入或發佈。",
  "審閱結束碼　0 仍要留意狀態提示　1 清單格式錯誤　2 參數或輸入錯誤　3 待人手核對"
].join("\n");

const itemFields = new Set(["id", "title", "category", "organizer", "deadline", "deadlineTime",
  "deadlineType", "opensOn", "deadlineNote", "summary", "eligibility", "benefit", "tags", "years",
  "url", "verifiedOn", "sourceNote", "extraSource", "campusExamples", "recommend"]);
const schoolFields = new Set(["label", "deadline", "deadlineTime", "contactBy", "detail", "url", "verifiedOn"]);
const yearNames = new Set(["Year 1", "Year 2", "Year 3", "Year 4+"]);
const sensitive = new Set(["deadline", "deadlineTime", "deadlineType", "opensOn", "deadlineNote", "eligibility",
  "years", "recommend", "contactBy", "detail", "url", "extraSource", "sourceNote"]);
const keyed = (rows, field) => new Map(rows.map(row => [row[field], row]));

function comparison(before, after) {
  const changes = [];
  function compare(id, oldRow, row, campus) {
    const name = label(id, campus);
    if (!oldRow || !row) {
      const record = row || oldRow;
      changes.push({ name, action: row ? "add" : "remove", title: record.title, date: dateLabel(record, campus),
        eligibility: campus ? record.detail : record.eligibility, url: record.url });
    } else {
      const fields = [];
      for (const field of new Set([...Object.keys(oldRow), ...Object.keys(row)])) {
        if (field === "campusExamples" || isDeepStrictEqual(oldRow[field], row[field])) continue;
        fields.push({ field, before: oldRow[field], after: row[field] });
      }
      if (fields.length) changes.push({ name, action: "change", fields });
    }
  }
  const oldList = keyed(before, "id"), list = keyed(after, "id");
  for (const id of new Set([...oldList.keys(), ...list.keys()])) {
    const old = oldList.get(id), next = list.get(id);
    compare(id, old, next);
    // A school is identified by its actual label, never by its array position.
    const previous = keyed(old?.campusExamples || [], "label");
    const current = keyed(next?.campusExamples || [], "label");
    for (const campus of new Set([...previous.keys(), ...current.keys()])) {
      compare(id, previous.get(campus), current.get(campus), campus);
    }
  }
  return changes;
}

function conflicts(items, flag, info) {
  const titles = new Map(), sources = new Map();
  for (const row of items) {
    const title = row.title.normalize("NFKC").toLowerCase().replace(/[\p{P}\p{Z}\s]+/gu, "");
    if (title && titles.has(title)) flag("duplicate", row.id, "名稱與 " + titles.get(title) + " 相近，請核對是否同屆同組");
    else if (title) titles.set(title, row.id);
    if (!row.url) continue;
    const url = new URL(row.url);
    url.hash = "";
    for (const name of [...url.searchParams.keys()]) {
      if (/^(utm_|fbclid$|gclid$)/i.test(name)) url.searchParams.delete(name);
    }
    const same = sources.get(url.href) || [];
    same.push(row.id);
    sources.set(url.href, same);
  }
  for (const ids of sources.values()) {
    if (ids.length > 1) info.push("共用主辦方頁面　" + ids.join("、") + "。可能係不同計劃，請分開核對。");
  }
}

function dateChecks(items, clock, flag, info) {
  const state = { unknown: [], closed: [], today: [], upcoming: [], stale: [] };
  function fields(record, accepted, name) {
    const other = Object.keys(record).filter(key => !accepted.has(key));
    if (other.length) flag("field", name, "網站未使用欄位 " + other.join("、") + "，請核對拼寫及時區");
  }
  function check(id, row, campus) {
    const name = label(id, campus);
    fields(row, campus ? schoolFields : itemFields, name);
    const display = name + "　" + dateLabel(row, campus);
    if (!row.verifiedOn || !row.url) flag("unverified", name, "缺少官方網址或核對日期");
    else {
      const days = daysUntil(clock.day, row.verifiedOn);
      if (days >= 30) state.stale.push(name + "　上次核對 " + row.verifiedOn + "（" + days + " 日前）");
    }
    if (campus ? !row.deadline : row.deadlineType === "unknown") {
      state.unknown.push(display + "　" + (row.deadlineNote || row.detail || "請另查公告"));
    } else if (hasPassed(row, clock)) {
      state.closed.push(display);
    } else if (row.deadline === clock.day) {
      state.today.push(display);
    } else if (!campus && status(row, clock) === "notYet") {
      state.upcoming.push(name + "　" + row.opensOn + " 開放");
    }
    if (!(campus ? row.detail : row.eligibility)?.trim()) flag("eligibility", name, "未列資格或程序，請查原公告");
  }
  for (const row of items) {
    check(row.id, row);
    if (row.campusExamples?.length === 0 && !hasPassed(row, clock)) {
      state.unknown.push(row.id + "　未列校內學生期限。" +
        (row.deadlineType === "nomination" ? "大學提名日只適用於大學。" : "請向所屬院校核實。"));
    }
    const years = row.years || [];
    if (years.some(year => !yearNames.has(year)) || new Set(years).size !== years.length) {
      flag("years", row.id, "年級標籤重複或配對頁未支援　" + years.join("、"));
    }
    if (row.sourceNote) info.push(row.id + "　" + row.sourceNote);
    if (row.extraSource) fields(row.extraSource, new Set(["label", "url"]), row.id + " · extraSource");
    const links = new Map();
    for (const campus of row.campusExamples || []) {
      check(row.id, campus, campus.label);
      if (links.has(campus.url)) flag("campusSource", label(row.id, campus.label),
        "院校網址與 " + links.get(campus.url) + " 相同，請核對公告歸屬");
      else links.set(campus.url, campus.label);
    }
  }
  return state;
}

function review(base, draft, clock, evidence, inspect) {
  const previous = inspect(base, clock.day);
  const current = base === draft ? previous : inspect(draft, clock.day);
  const errors = current.errors.slice();
  if (base !== draft) errors.push(...previous.errors.map(error => "比較起點　" + error));
  const info = current.notes.slice(), issues = [];
  const report = {
    asOf: clock.day + "T" + clock.time + "+08:00", baseUpdated: base.lastUpdated,
    draftUpdated: draft.lastUpdated, baseCount: previous.count, draftCount: current.count,
    errors, issues, info, changes: null
  };
  // Never hide invalid rows by using the website's partial display as a diff input.
  if (errors.length) return report;
  const flag = (code, name, message) => issues.push({ code, name, message });
  const items = draft.opportunities;
  report.changes = comparison(base.opportunities, items);
  if (!items.length) flag("empty", "清單", "空清單會移除公開資料副本，請確認是否預期");
  if (draft.lastUpdated < base.lastUpdated) flag("rollback", "清單", "草稿更新日早過比較起點");
  const top = Object.keys(draft).filter(k => k !== "lastUpdated" && k !== "opportunities");
  if (top.length) flag("field", "清單", "未識別欄位 " + top.join("、"));
  for (const change of report.changes) {
    if (change.action === "remove") flag("removed", change.name, "原有收藏或院校選擇會暫時失去對應公告");
    if (change.fields?.some(f => sensitive.has(f.field)) && !change.fields.some(f => f.field === "verifiedOn")) {
      flag("unchangedCheck", change.name, "期限、資格或來源有改動，核對日期未變。請確認已查同一屆公告");
    }
  }
  conflicts(items, flag, info);
  report.dates = dateChecks(items, clock, flag, info);
  report.evidence = compareEvidence(items, evidence, flag);
  return report;
}

const fieldLabels = {
  deadline: "截止日期", deadlineTime: "香港時刻", deadlineType: "期限種類", contactBy: "最遲聯絡日標記",
  opensOn: "開放日", deadlineNote: "期限備註", detail: "校內資格及程序", eligibility: "申請資格",
  years: "年級配對", recommend: "推薦設定", verifiedOn: "核對日", url: "公告網址",
  sourceNote: "來源說明", extraSource: "補充來源"
};
const value = data => data === undefined ? "（未列）" : JSON.stringify(data);
const clean = line => line.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "�");

function render(report) {
  const { errors, changes, issues, dates, evidence, info } = report;
  const lines = [
    "Radar HK　發布前審閱　" + report.asOf.slice(0, 16).replace("T", " ") + " 香港時間",
    "本機比較　" + report.baseUpdated + "（" + report.baseCount + " 項） → " +
      report.draftUpdated + "（" + report.draftCount + " 項）",
    "只讀本機資料。冇連線查公告、判定資格、修改清單或發佈。"
  ];
  const section = (name, rows) => {
    if (rows.length) lines.push("", "【" + name + "】" + rows.length, ...rows.map(row => "  • " + row));
  };
  if (errors.length) {
    section("清單格式錯誤", errors);
    lines.push("為免將無效項目誤當移除，請先修正格式再比較。");
  } else {
    lines.push("核對紀錄　" + evidence.supplied + " 份，所查欄位相符 " + evidence.matched +
      "，有差異 " + evidence.conflicts + "，草稿未有對應核對紀錄 " + evidence.missing + "，核對紀錄喺草稿未見 " + evidence.unused);
    lines.push("", "【改動預覽】" + changes.length + " 個項目或院校公告");
    if (!changes.length) lines.push("  項目同院校公告內容冇改動。");
    for (const change of changes) {
      if (change.action === "change") {
        lines.push("  ~ " + change.name);
        for (const diff of change.fields) {
          const field = Object.hasOwn(fieldLabels, diff.field) ? fieldLabels[diff.field] + " (" + diff.field + ")" : diff.field;
          lines.push("    " + field + "　" + value(diff.before) + " → " + value(diff.after));
        }
      } else {
        lines.push("  " + (change.action === "add" ? "+ 新增 " : "− 移除 ") + change.name +
          (change.title ? "　" + change.title : ""), "    " + change.date + "　" + (change.eligibility || "資格待補"),
          "    " + (change.url || "官方來源待補"));
      }
    }
    if (issues.length) {
      const groups = new Map();
      for (const issue of issues) {
        if (!groups.has(issue.name)) groups.set(issue.name, []);
        groups.get(issue.name).push(issue.message);
      }
      lines.push("", "【待人手核對】" + groups.size + " 組，共 " + issues.length + " 個提示");
      for (const [name, messages] of groups) {
        lines.push("  " + name, ...messages.map(message => "    • " + message));
      }
    }
    section("日期待確認", dates.unknown);
    section("今日到期，時刻未列須另查", dates.today);
    section("已過相關期限，其他院校另查", dates.closed);
    section("尚未開放", dates.upcoming);
    section("核對已滿 30 日，建議複查", dates.stale);
    section("來源及範圍提示", info);
  }
  return lines.map(clean).join("\n");
}

function run(args, { live, inspect, readJSON }) {
  const { values, positionals, tokens } = parseArgs({ args, allowPositionals: true, tokens: true, options: {
    base: { type: "string" }, evidence: { type: "string" }, at: { type: "string" },
    json: { type: "boolean" }, help: { type: "boolean" }
  } });
  if (values.help) return console.log(help);
  const flags = tokens.filter(t => t.kind === "option").map(t => t.name);
  if (positionals.length > 1 || new Set(flags).size !== flags.length ||
      values.base === "-" || values.evidence === "-") throw new Error("只接受一份草稿，參數唔可以重複。請查看 --help");
  let clock = hongKongClock();
  if (values.at !== undefined) {
    const [day, time] = values.at.split("T");
    if (!validDate(day) || !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d$/.test(values.at)) {
      throw new Error("--at 要用有效香港日期同時間，例如 2026-12-28T12:00");
    }
    clock = { day, time };
  }
  const file = positionals[0] ?? live;
  const baseFile = values.base ?? live;
  const evidence = evidenceIndex(readJSON(values.evidence ?? path.join(__dirname, "notice-evidence.json")), clock.day);
  const base = readJSON(baseFile);
  const report = review(base, file === baseFile ? base : readJSON(file), clock, evidence, inspect);
  process.exitCode = report.errors.length ? 1 : report.issues.length ? 3 : 0;
  console.log(values.json ? JSON.stringify(report, null, 2) : render(report));
}

module.exports = { run };
