const { test } = require("node:test");
const assert = require("node:assert/strict");
const { read, validItem } = require("../feed.js");
const data = require("../opportunities.json");

const item = {
  id: "a-1", title: "研習計劃", organizer: "大學", summary: "介紹",
  category: "實習", url: "https://example.org/info", deadline: "2028-02-29"
};
const campus = {
  ...item, deadline: null, deadlineType: "campus", deadlineNote: "請向學校查詢。",
  campusExamples: [{ label: "甲校", url: "https://example.edu/notice" }]
};

test("the published feed has unique IDs, safe sources and valid dates", () => {
  for (const row of data.opportunities) assert.ok(validItem(row), row.id);
  const parsed = read(data);
  assert.ok(parsed.lastUpdated);
  assert.equal(parsed.skipped, 0);
  assert.deepEqual(parsed.opportunities, data.opportunities);
});

test("an empty list is distinct from a malformed or wholly unreadable feed", () => {
  assert.deepEqual(read({ opportunities: [] }).opportunities, []);
  for (const input of [null, {}, [], { opportunities: {} }, { opportunities: [null, {}] }]) {
    assert.throws(() => read(input), TypeError);
  }
});

test("one bad record or duplicate does not hide the rest of the feed", () => {
  const second = { ...campus, id: "b-2" };
  const parsed = read({ opportunities: [null, item, { ...item, title: "duplicate" }, second] });
  assert.deepEqual(parsed.opportunities, [item, second]);
  assert.equal(parsed.skipped, 2);
});

test("reject malformed fields, impossible dates and non-HTTPS links", () => {
  assert.ok(validItem(item));
  for (const change of [
    { id: 'id" invalid' }, { title: " " }, { category: "unknown" }, { tags: "AI" },
    { years: [1] }, { recommend: "false" }, { summary: {} }, { deadline: null }, { deadline: "2027-02-29" },
    { deadline: "2027-13-01" }, { deadline: "2027-1-1" }, { deadlineType: "nomintion" },
    { url: "javascript:void(0)" }, { url: "//example.org" }, { url: "https://a:b@example.org" },
    { url: "https://example.org/\r\nx" }, { url: "https://" }
  ]) assert.equal(validItem({ ...item, ...change }), false, JSON.stringify(change));
});

test("campus notices and institutional nominations cannot become general dates", () => {
  assert.ok(validItem(campus));
  assert.ok(validItem({ ...campus, deadlineType: "nomination", deadline: item.deadline }));
  for (const change of [
    { deadline: item.deadline }, { deadlineType: "nomination" },
    { deadlineType: undefined, deadline: item.deadline },
    { deadlineNote: "" }, { campusExamples: null }, { campusExamples: [null] },
    { campusExamples: [{ label: "甲校", url: "data:text/plain,example" }] }
  ]) assert.equal(validItem({ ...campus, ...change }), false, JSON.stringify(change));
});

test("current awards retain separate programme, campus and nomination dates", () => {
  const byId = new Map(data.opportunities.map(row => [row.id, row]));
  for (const id of ["hsbc-global-scholarship-2027", "hsbc-hk-scholarship-2027", "asean-internship-2027"]) {
    assert.equal(byId.get(id).deadlineType, "campus", id);
    assert.equal(byId.get(id).deadline, null, id);
  }
  const inno = byId.get("inno-tech-scholarship-2027");
  const hkie = byId.get("hkie-scholarship-2026-27");
  assert.equal(inno.deadlineType, "nomination");
  assert.equal(inno.deadline, "2027-02-05");
  assert.equal(hkie.deadlineType, "nomination");
  assert.equal(hkie.deadline, "2026-09-30");
  const notice = (row, host) => row.campusExamples.find(c => new URL(c.url).hostname === host);
  const cuhk = notice(inno, "admission.cuhk.edu.hk");
  assert.equal(cuhk.deadline, "2026-12-28");
  assert.match(cuhk.detail, /CUWebForm/);
  const poly = notice(inno, "www.polyu.edu.hk");
  assert.equal(poly.deadline, "2027-01-08");
  assert.equal(poly.contactBy, true);
  assert.equal(notice(inno, "sa.hkbu.edu.hk").deadline, "2027-01-18");
  const globalAward = byId.get("hsbc-global-scholarship-2027");
  const hkbu = notice(globalAward, "sa.hkbu.edu.hk");
  assert.deepEqual([hkbu.deadline, hkbu.deadlineTime], ["2027-01-08", "18:00"]);
  assert.match(hkbu.detail, /2025\/26.*3\.40/);
  assert.match(notice(globalAward, "www.polyu.edu.hk").detail, /2026\/27.*3\.70/);
  const localAward = notice(byId.get("hsbc-hk-scholarship-2027"), "sa.hkbu.edu.hk");
  assert.deepEqual([localAward.deadline, localAward.deadlineTime], ["2027-01-28", "23:59"]);
  assert.equal(notice(byId.get("asean-internship-2027"), "www.polyu.edu.hk").deadline, "2027-01-10");
});
