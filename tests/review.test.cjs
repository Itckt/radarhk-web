const { test } = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { evidenceIndex, compareEvidence } = require("../scripts/review-notices.cjs");
const cli = require.resolve("../scripts/check-feed.cjs");
const live = require.resolve("../opportunities.json");
const base = require(live);
const evidence = require("../scripts/notice-evidence.json");
const today = "2026-12-28", at = today + "T12:00";
const globalId = "hsbc-global-scholarship-2027", innovation = "inno-tech-scholarship-2027";
const hult = "hult-prize-2027", hkpc = "hkpc-summer-innotalent-2027";
const find = (feed, id) => feed.opportunities.find(row => row.id === id);
const school = (feed, id, code) => find(feed, id).campusExamples.find(c => c.label.includes(code));

function run(args, input = "", tz = "UTC", nodeOptions = []) {
  const result = spawnSync(process.execPath, [...nodeOptions, cli, ...args], {
    cwd: __dirname, encoding: "utf8", input, env: { ...process.env, TZ: tz }, timeout: 15000
  });
  assert.ifError(result.error);
  assert.equal(result.signal, null);
  return result;
}

function report(data, status = 0, time = at, tz = "UTC") {
  const args = ["--review", "--at", time, "--json"];
  if (data) args.push("-");
  const result = run(args, data ? JSON.stringify(data) : "", tz);
  assert.equal(result.status, status, result.stderr || result.stdout);
  assert.equal(result.stderr, "");
  return JSON.parse(result.stdout);
}

test("the real review command checks all public notices from outside the site directory without writing", () => {
  const files = [live, require.resolve("../scripts/notice-evidence.json")];
  const before = files.map(f => [fs.readFileSync(f), fs.statSync(f).mtimeMs]);
  const result = report();
  assert.deepEqual(result.evidence, { supplied: 32, matched: 32, conflicts: 0, missing: 0, unused: 0 });
  assert.equal(result.draftCount, 22);
  assert.deepEqual(result.changes, []);
  assert.deepEqual(result.issues, []);
  assert.equal(result.dates.closed.length, 3);
  assert.equal(result.dates.unknown.length, 1);
  assert.match(result.dates.unknown[0], /hkpc.*3 月底/);
  assert.equal(result.dates.today.length, 2);
  assert.equal(result.dates.upcoming.length, 1);
  assert.ok(result.info.some(line => /共用.*hsbc-global.*hsbc-hk/.test(line)));
  assert.ok(result.info.some(line => /中英文.*優勢.*確認/.test(line)));
  if (process.allowedNodeEnvironmentFlags.has("--permission")) {
    const restricted = run(["--review", "--at", at], "", "UTC",
      ["--permission", "--allow-fs-read=" + path.dirname(live)]);
    assert.equal(restricted.status, 0, restricted.stderr);
    assert.match(restricted.stdout, /所查欄位相符 32/);
  }
  assert.deepEqual(files.map(f => [fs.readFileSync(f), fs.statSync(f).mtimeMs]), before);
});

test("order alone makes no diff, and a relabelled campus cannot inherit the old school's evidence", () => {
  const draft = structuredClone(base);
  draft.opportunities.reverse();
  find(draft, globalId).campusExamples.reverse();
  assert.deepEqual(report(draft).changes, []);
  school(draft, globalId, "HKBU").label = "示例院校";
  const result = report(draft, 3);
  assert.deepEqual(result.changes.map(c => c.action), ["remove", "add"]);
  assert.equal(result.evidence.unused, 1);
  assert.equal(result.evidence.missing, 1);
  assert.ok(result.issues.some(i => i.code === "unused" && i.name.includes("HKBU")));
});

test("a GPA swap and an incorrect university link are flagged at the exact campus, never auto-resolved", () => {
  const draft = structuredClone(base);
  const bu = school(draft, globalId, "HKBU"), poly = school(draft, globalId, "PolyU");
  [bu.detail, poly.detail] = [poly.detail, bu.detail];
  bu.url = poly.url;
  const result = report(draft, 3);
  const alerts = result.issues.filter(i => i.code === "eligibility");
  assert.equal(alerts.length, 2);
  assert.ok(alerts.some(i => i.name.includes("HKBU") && /2025\/26.*3\.40/.test(i.message)));
  assert.ok(alerts.some(i => i.name.includes("PolyU") && /2026\/27.*3\.70/.test(i.message)));
  assert.ok(result.issues.some(i => i.code === "campusSource" && /HKBU/.test(i.message)));
  assert.ok(result.issues.some(i => i.code === "source" && i.name.includes("HKBU")));
  assert.ok(!result.issues.some(i => i.name.includes("CUHK")));
  const preview = run(["--review", "-", "--at", at], JSON.stringify(draft));
  assert.equal(preview.status, 3);
  assert.match(preview.stdout, /改動預覽[\s\S]*HKBU[\s\S]*3\.40.*→.*3\.70/);
});

test("GMT conversion compares the original instant to the Hong Kong day, even across a year or leap day", () => {
  const draft = structuredClone(base);
  Object.assign(find(draft, hult), { deadline: "2027-02-28", deadlineTime: "23:59" });
  const west = report(draft, 3, at, "America/New_York");
  const east = report(draft, 3, at, "Pacific/Kiritimati");
  assert.deepEqual(west, east);
  assert.ok(west.issues.some(i => i.code === "deadline" && /23:59Z.*香港 2027-03-01 07:59/.test(i.message)));
  const ref = evidence.notices.find(r => r.id === hult);
  for (const [deadline, expected] of [
    ["2027-12-31T16:00Z", "2028-01-01T00:00"],
    ["2028-02-29T00:00+14:00", "2028-02-28T18:00"],
    ["2028-02-29T15:20-08:00", "2028-03-01T07:20"],
    ["2028-02-29", "2028-02-29"]
  ]) {
    const index = evidenceIndex({ version: 1, notices: [{ ...ref, deadline }] }, today);
    assert.equal([...index.values()][0].local, expected);
  }
});

test("the listed cutoff minute expires four schools but a date-only contact day lasts until the next day", () => {
  const first = report(null, 0, "2027-01-08T17:59").dates;
  const end = report(null, 0, "2027-01-08T18:00").dates;
  assert.equal(first.today.filter(v => v.includes(globalId)).length, 4);
  assert.equal(end.closed.filter(v => v.includes(globalId)).length, 4);
  assert.ok(end.today.some(v => /PolyU.*最遲聯絡日.*未列時刻/.test(v)));
  assert.ok(!end.closed.some(v => /HKBU.*01-18/.test(v)));
  assert.ok(report(null, 0, "2027-01-09T00:00").dates.closed.some(v => /PolyU.*最遲聯絡日/.test(v)));
  assert.equal(report(null, 0, "2027-01-27T00:00").dates.stale.length, 32);
});

test("replacing a contact date or an unknown month with a deadline requires human inspection", () => {
  const draft = structuredClone(base);
  school(draft, innovation, "PolyU").contactBy = false;
  const hiring = find(draft, hkpc);
  delete hiring.deadlineType;
  hiring.deadline = "2027-03-31";
  const result = report(draft, 3);
  assert.ok(result.issues.some(i => i.code === "kind" && /最遲聯絡日.*校內截止/.test(i.message)));
  assert.ok(result.issues.some(i => i.name === hkpc && /日期待確認.*主辦方截止/.test(i.message)));
  assert.ok(result.issues.some(i => i.name === hkpc && i.code === "deadline"));
  assert.ok(!result.issues.some(i => i.name === innovation));
});

test("suspected duplicates, lost notices and ignored website fields are visible even when input counts match", () => {
  const draft = structuredClone(base);
  const row = find(draft, hult);
  const copy = { ...row, title: "  ＨＵＬＴ  Prize 2027（霍特獎 · 主題：Unlimited）", id: "example-id" };
  draft.opportunities[0] = copy;
  row.timezone = "GMT";
  row.years = ["Year 2", "Year 2", "Year 8"];
  const result = report(draft, 3);
  assert.equal(result.baseCount, result.draftCount);
  for (const code of ["duplicate", "removed", "unused", "missing", "field", "years"]) {
    assert.ok(result.issues.some(i => i.code === code), code);
  }
  assert.ok(result.changes.some(c => c.action === "add" && c.name === copy.id));
  assert.ok(result.changes.some(c => c.action === "remove" && c.name === base.opportunities[0].id));
});

test("disputed wording and missing backup sources prompt review without pronouncing eligibility", () => {
  const draft = structuredClone(base);
  const row = find(draft, "hkstp-summer-internship-2027");
  delete row.extraSource;
  delete row.verifiedOn;
  row.sourceNote = "語言待確認";
  row.eligibility = "";
  find(draft, "hkystic-2027").recommend = true;
  const result = report(draft, 3);
  for (const code of ["source", "sourceNote", "unverified", "eligibility", "recommend", "unchangedCheck"]) {
    assert.ok(result.issues.some(i => i.code === code), code);
  }
  assert.ok(result.issues.some(i => i.code === "source" && /補充來源.*1957.*無/.test(i.message)));
});

test("an invalid row prevents a misleading diff or a claim of successful review", () => {
  const draft = structuredClone(base);
  draft.opportunities.push(structuredClone(draft.opportunities[0]));
  school(draft, innovation, "HKBU").deadline = "2027-02-06";
  find(draft, hult).deadline = "2027-02-29";
  find(draft, hkpc).deadline = "2027-03-31";
  find(draft, "hk-ai-challenge-2027").url = "http://example.org/programme";
  const result = report(draft, 1);
  assert.equal(result.changes, null);
  assert.equal(result.evidence, undefined);
  for (const text of ["重複 ID", "遲過大學提名日", "日期無效", "deadline 要填 null", "HTTPS"]) {
    assert.ok(result.errors.some(e => e.includes(text)), text);
  }
  assert.equal(report({ ...base, lastUpdated: "2030-01-01" }, 1).changes, null);
  const plain = run(["--review", "-", "--at", at], JSON.stringify(draft));
  assert.match(plain.stdout, /先修正格式/);
  assert.doesNotMatch(plain.stdout, /移除 hk/);
});

test("bad evidence never silently falls back to current data or a guessed timezone", () => {
  const known = evidence.notices.find(r => r.id === hult);
  const check = notices => evidenceIndex({ version: 1, notices }, today);
  for (const deadline of ["2027-02-29", "2027-03-01T10:00", "2027-03-01T10:00-00:00",
    "2027-03-01T10:00+14:30", "2027-03-01T24:00Z", "2027-03-01T16:00HKT", null, 20270301]) {
    assert.throws(() => check([{ ...known, deadline }]));
  }
  for (const patch of [{ url: "http://example.org/" }, { kind: "campus" }, { verifiedOn: "2026-12-29" },
    { kind: "other" }, { term: ["typo"] }, { terms: [42] }, { opensOn: "2027-03-15" }]) {
    assert.throws(() => check([{ ...known, ...patch }]));
  }
  assert.throws(() => check([known, known]), /重複/);
  assert.throws(() => evidenceIndex({ version: 9, notices: [] }, today));
});

test("help, positional input and explicit flags stay local, preserve literal text and reject invalid input", () => {
  assert.match(run(["--help"]).stdout, /--review.*[\s\S]*--evidence/);
  for (const args of [
    ["--at", "2027-02-29T23:59"], ["--at", "2027-03-01T24:00"], ["--at", "2027-02-01T00:00Z"],
    ["--unknown"], ["--at", at, "--at", at], ["--base", "-"], ["--evidence", "-"], ["--evidence", live],
    ["https://example.org/data.json"], ["//host/file"], ["not-an-existing-file.json"], ["a", "b"]
  ]) assert.equal(run(["--review", ...args]).status, 2, args.join(" "));
  for (const input of ["{", "[]", "null", Buffer.from([0xc3, 0x28])]) {
    assert.equal(run(["--review", "-"], input).status, 2);
  }
  const draft = structuredClone(base);
  draft.opportunities[0].sourceNote = "合成\u001b[31m提示\n第二行\u202e";
  const result = run(["--review", "--base", live, "--evidence", require.resolve("../scripts/notice-evidence.json"),
    "--at", at, "-"], JSON.stringify(draft));
  assert.equal(result.status, 3);
  assert.doesNotMatch(result.stdout, /\u001b|\u202e/);
  assert.match(result.stdout, /第二行/);
});

test("GPA and team-size fragments cannot match a larger number with the same digits", () => {
  const draft = structuredClone(base);
  const schoolRow = school(draft, globalId, "THEi");
  schoolRow.detail = schoolRow.detail.replace("3.7", "3.79");
  const contest = find(draft, "alphasights-asia-case-comp-2027");
  contest.eligibility = contest.eligibility.replace("4 人組隊", "14 人組隊");
  const check = report(draft, 3);
  const affected = check.issues.filter(issue => issue.code === "eligibility");
  assert.equal(affected.length, 2);
  assert.ok(affected.some(item => item.name.includes("THEi") && item.message.includes("3.7")));
  assert.ok(affected.some(item => item.name === contest.id && item.message.includes("4 人組隊")));
});

test("the comparison starts at the specified baseline, and empty or unverified input is never silently accepted", () => {
  const current = run(["--review", "--base", live, "--at", at, "--json"], "");
  assert.equal(current.status, 0);
  assert.deepEqual(JSON.parse(current.stdout), report());
  const empty = report({ lastUpdated: today, opportunities: [] }, 3);
  assert.ok(empty.issues.some(i => i.code === "empty"));
  assert.equal(empty.changes.filter(c => c.action === "remove").length, 32);
  const draft = structuredClone(base);
  const row = find(draft, hkpc);
  row.url = null;
  row.sourceNote = "官方網頁待補";
  delete row.verifiedOn;
  const result = report(draft, 3);
  assert.ok(result.issues.some(i => i.name === hkpc && i.code === "unverified"));
  assert.ok(result.dates.unknown.some(text => text.includes(hkpc)));
});

test("an active university nomination without campus examples still lacks a student deadline", () => {
  const draft = structuredClone(base);
  for (const id of [innovation, "asean-internship-2027"]) find(draft, id).campusExamples = [];
  const result = report(draft, 3);
  assert.equal(result.changes.filter(c => c.action === "remove").length, 4);
  assert.ok(result.dates.unknown.some(line => line.includes(innovation) && /只適用於大學/.test(line)));
  assert.ok(result.dates.unknown.some(line => /asean-internship.*未列校內學生期限/.test(line)));
  assert.ok(!result.dates.unknown.some(line => line.includes("hkie-scholarship-2026-27")));
});

test("each dated reference checks an eligibility or procedure phrase, including the Hult age cutoff", () => {
  const draft = structuredClone(base);
  for (const row of draft.opportunities) {
    row.eligibility = row.id === hult ? row.eligibility.replace("18 歲", "16 歲") : "示例資格，請勿採用。";
    for (const campus of row.campusExamples || []) campus.detail = "示例程序，請勿採用。";
  }
  const result = report(draft, 3);
  const edits = result.issues.filter(i => i.code === "eligibility");
  assert.equal(edits.length, 32);
  assert.equal(result.evidence.conflicts, 32);
  assert.equal(result.evidence.matched, 0);
  assert.ok(edits.some(i => i.name === hult && /2 月 28 日滿 18 歲/.test(i.message)));
  assert.equal(edits.filter(i => i.name.includes(" · ")).length, 10);
});

test("a reference without any eligibility excerpts explicitly marks the gap", () => {
  for (const terms of [undefined, []]) {
    const supplied = structuredClone(evidence);
    supplied.notices.find(r => r.id === hult).terms = terms;
    const issues = [];
    compareEvidence(base.opportunities, evidenceIndex(supplied, today),
      (code, name, message) => issues.push({ code, name, message }));
    assert.deepEqual(issues.map(i => [i.code, i.name]), [["coverage", hult]]);
    assert.match(issues[0].message, /未能比較/);
  }
});
