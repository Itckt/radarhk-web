// Offline editorial check. It never follows a URL or writes to the feed.
const fs = require("node:fs");
const path = require("node:path");
const { validDate, validItem, validSource } = require("../feed.js");
const { hongKongDay, daysUntil } = require("../deadlines.js");

function invalidDateHint(row) {
  if (!row || typeof row !== "object") return "";
  for (const field of ["deadline", "opensOn"]) {
    if (row[field] != null && !validDate(row[field])) return field + " 日期無效";
  }
  if (row.opensOn && row.deadline && row.opensOn > row.deadline) return "opensOn 遲過 deadline";
  if (["unknown", "campus"].includes(row.deadlineType) && row.deadline !== null) {
    return "未知日期或按校截止嘅 deadline 要填 null";
  }
  if (row.deadlineType && row.deadlineTime !== undefined) return "冇統一學生期限，請移除共用 deadlineTime";
  for (const [index, school] of (Array.isArray(row.campusExamples) ? row.campusExamples : []).entries()) {
    const field = "campusExamples[" + index + "].deadline";
    if (school?.deadline != null && !validDate(school.deadline)) return field + " 日期無效";
    if (row.deadlineType === "nomination" && school?.deadline > row.deadline) return field + " 遲過大學提名日";
  }
  return "";
}

function inspect(data, today) {
  if (!Array.isArray(data?.opportunities)) throw new Error("缺少 opportunities 陣列");
  const { lastUpdated, opportunities } = data;
  const errors = [], notes = [], links = [], checks = [];
  const ids = new Set();
  if (!validDate(lastUpdated) || lastUpdated > today) errors.push("lastUpdated 要用有效日期，唔可以遲過香港今日");

  function source(record, field, supplement = false) {
    if (record?.url === null && !supplement) notes.push(field + " 未有官方來源");
    else if (!validSource(record?.url)) errors.push(field + ".url 要用完整公開 HTTPS 網址");
    else links.push(record.url);
    if (supplement || !record?.url) return;
    if (record.verifiedOn === undefined) notes.push(field + " 未有核對日期");
    else if (!validDate(record.verifiedOn) || record.verifiedOn > lastUpdated || record.verifiedOn > today) {
      errors.push(field + ".verifiedOn 無效或遲過清單更新日／香港今日");
    } else checks.push(record.verifiedOn);
  }

  opportunities.forEach((row, i) => {
    const field = "opportunities[" + i + "]";
    const label = field + (typeof row?.id === "string" ? " (" + row.id + ")" : "");
    if (ids.has(row?.id)) errors.push(label + " 重複 ID");
    if (row?.id) ids.add(row.id);
    const previous = errors.length;
    source(row, field);
    if (row?.extraSource !== undefined) source(row.extraSource, field + ".extraSource", true);
    if (Array.isArray(row?.campusExamples)) row.campusExamples.forEach((campus, j) =>
      source(campus, field + ".campusExamples[" + j + "]"));
    if (!validItem(row, lastUpdated) && errors.length === previous) {
      errors.push(label + " " + (invalidDateHint(row) ||
        "未通過網站資料檢查，請核對必填欄位、類別、日期、時刻及院校公告"));
    }
  });

  if (!opportunities.length) notes.push("清單係空嘅，讀取後會清除瀏覽器嘅清單副本");
  return { errors, notes, links, oldest: checks.sort()[0], count: opportunities.length };
}

function readJSON(file) {
  // Local files only. In particular, never resolve remote paths or follow URLs.
  if (!file || /^(?:[a-z][\w+.-]*:\/\/|[\\/]{2})/i.test(file)) throw new Error("只接受本機檔案或標準輸入");
  const bytes = fs.readFileSync(file === "-" ? 0 : file);
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
}

const live = path.join(__dirname, "..", "opportunities.json");
const args = process.argv.slice(2);
const review = args[0] === "--review";
try {
  if (review || args[0] === "--help") {
    require("./review-feed.cjs").run(review ? args.slice(1) : args, { live, inspect, readJSON });
  } else {
    if (args.length > 1) throw new Error("請用 --help 查看參數");
    const today = hongKongDay();
    const { errors, notes, links, oldest, count } = inspect(readJSON(args[0] || live), today);
    if (oldest) console.log("最早核對日期 " + oldest + "（" + daysUntil(today, oldest) + " 日前）");
    console.log(count + " 個項目，" + links.length + " 個有效連結欄位，" +
      new Set(links).size + " 個不同網址。離線檢查只核對格式，連線同公告內容需另查。");
    for (const note of notes) console.warn("提示　" + note);
    for (const error of errors) console.error("錯誤　" + error);
    if (errors.length) process.exitCode = 1;
  }
} catch (error) {
  console.error("無法檢查清單　" + error.message.replace(/[\p{Cc}\p{Cf}]/gu, "�"));
  process.exitCode = review ? 2 : 1;
}
