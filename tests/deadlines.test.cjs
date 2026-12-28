const test = require("node:test");
const assert = require("node:assert/strict");
const { hongKongDay, daysUntil, makeICS } = require("../deadlines.js");

const now = new Date("2026-12-27T16:00:00.000Z");
const item = {
  id: "demo", title: "設計, AI; 2027", organizer: "香港大專",
  deadline: "2026-12-31", deadlineNote: "下午 5:00 截止",
  summary: "大專生比賽📅".repeat(12) + "\r\n第二行\\備註",
  url: "https://example.org/apply"
};

test("Hong Kong midnight changes the countdown even outside Hong Kong", () => {
  assert.equal(hongKongDay(new Date(now.getTime() - 1)), "2026-12-27");
  assert.equal(hongKongDay(now), "2026-12-28");
  assert.equal(daysUntil("2026-12-28", hongKongDay(now)), 0);
  assert.equal(daysUntil("2026-12-27", hongKongDay(now)), -1);
  assert.equal(daysUntil("2027-01-01", hongKongDay(now)), 4);
});

test("all-day exports have a UTC stamp and exclusive end", () => {
  const ics = makeICS(item, now);
  assert.ok(ics.includes("DTSTAMP:20261227T160000Z\r\n"));
  assert.ok(ics.includes("DTSTART;VALUE=DATE:20261231\r\nDTEND;VALUE=DATE:20270101\r\n"));
  assert.ok(ics.endsWith("END:VCALENDAR\r\n"));
  for (const [deadline, next] of [["2028-02-28","20280229"], ["2028-02-29","20280301"], ["2027-02-28","20270301"]]) {
    assert.ok(makeICS({ ...item, deadline }).includes("DTEND;VALUE=DATE:" + next));
  }
});

test("folds UTF-8 safely and preserves punctuation, line breaks and deadline notes", () => {
  const ics = makeICS(item);
  for (const line of ics.split("\r\n")) assert.ok(Buffer.byteLength(line) <= 75);
  const unfolded = ics.replace(/\r\n /g, "");
  assert.ok(unfolded.includes("SUMMARY:[截止] 設計\\, AI\\; 2027\r\n"));
  assert.ok(unfolded.includes("大專生比賽📅".repeat(12) + "\\n第二行\\\\備註\\n下午 5:00 截止"));
});

test("campus and nomination dates cannot be exported as student deadlines", () => {
  for (const deadlineType of ["campus", "nomination"]) {
    assert.equal(makeICS({ ...item, deadlineType }), null);
  }
});

test("missing or invalid dates do not roll into the next month", () => {
  for (const deadline of [null, "", "2027-02-29", "2027-13-01"]) {
    assert.equal(makeICS({ ...item, deadline }), null);
  }
});
