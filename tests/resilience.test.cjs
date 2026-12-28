const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readBackup, validItem, validSource } = require("../feed.js");
const { hongKongClock, status, canExport, makeICS } = require("../deadlines.js");

const item = {
  id: "winter", title: "冬季計劃", organizer: "大學", summary: "介紹", category: "實習",
  url: "https://example.edu/notice", verifiedOn: "2027-12-29", deadline: "2028-01-01"
};

test("the same public HTTPS link rules protect primary, alternate and school notices", () => {
  for (const url of [
    "https://awards.example.edu.hk/post?lang=zh&v=3#notes", "https://大學.hk/公告",
    "HTTPS://EXAMPLE.EDU:443/@student/post", "https://example.edu/a%20b"
  ]) assert.ok(validSource(url), url);
  for (const url of [
    "https:///example.org/path", "https://@example.org/form", "https://name@example.edu",
    "https://example.org\\@test.hk", "https://127.0.0.1/form", "https://[::1]/",
    "https://2130706433/", "https://intranet/", "https://www.localhost/", "https://router.local/",
    "https://test..hk", "https://-school.hk/", "https://example.org/notice\u202etxt",
    "https://example.org/\u2066text", "https://example.org/\u200b", "https://example.org/\tbad"
  ]) {
    assert.equal(validSource(url), false, url);
    const link = { label: "通告", url };
    assert.equal(validItem({ ...item, url }), false, url);
    assert.equal(validItem({ ...item, extraSource: link }), false, url);
    assert.equal(validItem({ ...item, deadlineType: "campus", deadline: null,
      deadlineNote: "按校申請", campusExamples: [link] }), false, url);
  }
});

test("a backup must have a non-future update date and an entirely valid nonempty list", () => {
  const today = "2027-12-31";
  const backup = { lastUpdated: "2027-12-30", opportunities: [item] };
  assert.deepEqual(readBackup(JSON.stringify(backup), today), { ...backup, skipped: 0 });
  for (const raw of [null, "{", "null", "[]", "{}", "false"]) assert.equal(readBackup(raw, today), null);
  for (const change of [
    { lastUpdated: undefined }, { lastUpdated: "2027-12-32" }, { lastUpdated: "2028-01-01" },
    { lastUpdated: "2027-12-28" }, { opportunities: [] }, { opportunities: [item, item] },
    { opportunities: [null, item] }, { opportunities: [{ ...item, url: "https://localhost/" }] }
  ]) assert.equal(readBackup(JSON.stringify({ ...backup, ...change }), today), null, JSON.stringify(change));
});

test("published midnight, date-only and 23:59 deadlines remain distinct over New Year and leap day", () => {
  for (const [deadline, next] of [["2028-01-01", "20280102"], ["2028-02-29", "20280301"]]) {
    const dateOnly = { ...item, deadline };
    const midnight = { ...dateOnly, deadlineTime: "00:00" };
    const late = { ...dateOnly, deadlineTime: "23:59" };
    const at = offset => hongKongClock(new Date(Date.parse(deadline + "T00:00:00+08:00") + offset));
    assert.ok(canExport(midnight, at(-1)));
    assert.equal(status(midnight, at(0)), "closed");
    assert.ok(!canExport(midnight, at(0)));
    assert.ok(canExport(late, at(86339999)));
    assert.ok(!canExport(late, at(86340000)));
    assert.ok(canExport(dateOnly, at(86399999)));
    assert.ok(!canExport(dateOnly, at(86400000)));
    const text = makeICS(midnight, new Date("2027-12-31T00:00:00Z")).replace(/\r\n /g, "");
    assert.ok(text.includes("DTEND;VALUE=DATE:" + next + "\r\n"));
    assert.ok(text.includes("截止時間（香港）：00:00"));
  }
});

test("offline maintainer check names damaged links, duplicate IDs and bad dates without requiring a network", () => {
  const { spawnSync } = require("node:child_process");
  const script = require.resolve("../scripts/check-feed.cjs");
  const run = input => spawnSync(process.execPath, [script, "-"], { input, encoding: "utf8" });
  const row = { ...item, verifiedOn: "2024-02-29" };
  const valid = run(JSON.stringify({ lastUpdated: "2024-03-01", opportunities: [row] }));
  assert.equal(valid.status, 0, valid.stderr);
  assert.match(valid.stdout, /1 個項目，1 個有效連結欄位，1 個不同網址/);
  const invalid = run(JSON.stringify({
    lastUpdated: "2024-03-01",
    opportunities: [row, { ...row, extraSource: { label: "通告", url: "https://127.0.0.1" } },
      { ...row, id: "schools", deadline: null, deadlineType: "campus", deadlineNote: "各校不同",
        campusExamples: [{ label: "校內通告", url: "https://intranet/", verifiedOn: "2024-03-02" }] },
      { ...row, id: "impossible", deadline: "2027-02-29" }]
  }));
  assert.equal(invalid.status, 1);
  for (const text of ["重複 ID", "opportunities[1].extraSource.url", "opportunities[2].campusExamples[0].url",
    "opportunities[2].campusExamples[0].verifiedOn", "opportunities[3] (impossible)"]) {
    assert.ok(invalid.stderr.includes(text), invalid.stderr);
  }
  for (const bad of ["{", "null", "[]", '{"lastUpdated":"2999-01-01","opportunities":[]}']) {
    assert.equal(run(bad).status, 1, bad);
  }
});
