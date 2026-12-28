const { test } = require("node:test");
const assert = require("node:assert/strict");
const { status, hasPassed, hasVerification, hongKongClock, canExport, makeICS } = require("../deadlines.js");
const { validItem, read } = require("../feed.js");
const { opportunities, lastUpdated } = require("../opportunities.json");

const find = id => opportunities.find(row => row.id === id);
const at = timestamp => hongKongClock(new Date(timestamp));
const item = find("hkstp-summer-internship-2027");
const globalAward = find("hsbc-global-scholarship-2027");
const inno = find("inno-tech-scholarship-2027");

test("verification belongs to each record and campus, not the entire feed", () => {
  const sample = { ...item, verifiedOn: "2026-12-01" };
  const input = { lastUpdated: "2026-12-28", opportunities: [
    sample, { ...item, id: "missing", verifiedOn: undefined },
    { ...item, id: "later", verifiedOn: "2026-12-29" }
  ] };
  const parsed = read(input);
  assert.equal(parsed.skipped, 1);
  assert.equal(parsed.opportunities[0].verifiedOn, "2026-12-01");
  assert.equal(parsed.opportunities[1].verifiedOn, undefined);
  const clock = at("2026-12-27T17:00:00Z");
  assert.ok(hasVerification(sample, clock));
  assert.ok(!hasVerification(parsed.opportunities[1], clock));
  assert.ok(!canExport(parsed.opportunities[1], clock));
  assert.ok(!hasVerification(input.opportunities[2], clock));
  for (const current of [item, globalAward, inno, find("hkpc-summer-innotalent-2027")]) {
    assert.ok(current.verifiedOn && current.verifiedOn <= lastUpdated, current.id);
    for (const school of current.campusExamples || []) {
      assert.ok(school.verifiedOn && school.verifiedOn <= lastUpdated, school.label);
    }
  }
});

test("an approximate month never becomes a countdown or exportable student date", () => {
  const hkpc = find("hkpc-summer-innotalent-2027");
  const clock = at("2026-12-27T17:00:00Z");
  assert.equal(hkpc.deadline, null);
  assert.match(hkpc.deadlineNote, /3 月底.*額滿/);
  assert.equal(status(hkpc, clock), "unknown");
  assert.ok(!canExport(hkpc, clock));
  assert.equal(makeICS({ ...hkpc, deadline: "2027-03-31" }), null);
  const pending = { ...hkpc, url: null, verifiedOn: undefined, sourceNote: "主辦方尚未公布連結。" };
  assert.ok(validItem(pending));
  for (const change of [
    { deadline: "2027-03-31" }, { deadlineTime: "12:00" }, { opensOn: "2026-12-31" },
    { verifiedOn: "2026-12-01" }, { sourceNote: "" }, { deadlineNote: undefined },
    { url: "javascript:void(0)" }, { extraSource: { label: "來源", url: "https://example.org" } }
  ]) assert.ok(!validItem({ ...pending, ...change }), JSON.stringify(change));
});

test("the clock distinguishes Hong Kong midnight, noon and a date without a published time", () => {
  const before = at("2027-02-14T03:59:59Z");
  const noon = at("2027-02-14T04:00:00Z");
  assert.deepEqual(at("2027-02-13T16:00:00Z"), { day: "2027-02-14", time: "00:00" });
  assert.equal(status(item, before), "dated");
  assert.equal(canExport(item, before), true);
  assert.equal(status(item, noon), "closed");
  assert.equal(canExport(item, noon), false);
  assert.equal(status({ ...item, deadlineTime: undefined }, noon), "dated");
  assert.equal(status({ ...item, deadlineTime: undefined }, at("2027-02-14T16:00:00Z")), "closed");
  const ai = find("hk-ai-challenge-2027");
  assert.equal(status(ai, at("2027-01-31T15:59:59Z")), "notYet");
  assert.equal(status(ai, at("2027-01-31T16:00:00Z")), "dated");
});

test("a GMT closing time falling on the next Hong Kong day stays actionable until 07:59", () => {
  const hult = find("hult-prize-2027");
  assert.equal(status(hult, at("2027-02-28T23:58:59Z")), "dated");
  assert.equal(status(hult, at("2027-02-28T23:59:00Z")), "closed");
  const event = makeICS(hult, new Date("2027-02-28T22:00:00Z")).replace(/\r\n /g, "");
  assert.match(event, /DTSTART;VALUE=DATE:20270301\r\nDTEND;VALUE=DATE:20270302/);
  assert.match(event, /23:59 GMT/);
  assert.match(event, /截止時間（香港）：07:59/);
});

test("expired examples are distinct from the university nomination close", () => {
  const early = at("2027-01-08T09:59:59Z");
  const later = at("2027-01-08T10:00:00Z");
  assert.equal(status(globalAward, early), "campus");
  assert.equal(status(globalAward, later), "listedPast");
  assert.equal(status(inno, later), "campus");
  assert.equal(status(inno, at("2027-01-19T00:00:00Z")), "listedPast");
  assert.equal(status(inno, at("2027-02-06T00:00:00Z")), "closed");
  assert.ok(hasPassed(inno.campusExamples[0], later));
  for (const row of [inno, globalAward]) assert.ok(!canExport(row, early));
  const legacy = { label: "按院校公告", url: "https://example.edu/info" };
  assert.equal(status({ ...globalAward, campusExamples: [legacy] }, later), "campus");
});

test("invalid evidence, deadline windows and impossible campus combinations are rejected", () => {
  const campus = inno.campusExamples[0];
  for (const change of [
    { verifiedOn: "2027-02-29" }, { deadlineTime: "24:00" }, { deadlineTime: "12:60" },
    { deadlineTime: "1:00" }, { deadlineTime: true }, { opensOn: "2027-02-15" },
    { extraSource: { label: "來源", url: "data:text/plain,test" } }, { sourceNote: 3 }
  ]) assert.ok(!validItem({ ...item, ...change }), JSON.stringify(change));
  for (const change of [
    { deadline: "2027-02-06" }, { deadlineTime: "24:15" }, { contactBy: "yes" },
    { deadline: null, deadlineTime: "10:00" }, { detail: "" }, { verifiedOn: "2026-12-29" }
  ]) {
    const invalid = { ...inno, campusExamples: [{ ...campus, ...change }] };
    assert.ok(!validItem(invalid, "2026-12-28"), JSON.stringify(change));
  }
  assert.ok(!validItem({ ...inno, campusExamples: [campus, { ...campus, label: "  " + campus.label }] }));
});
