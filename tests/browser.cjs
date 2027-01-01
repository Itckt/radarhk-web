// Run explicitly with Node, Playwright and axe-core. No requests leave localhost.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const playwright = require("playwright");
const feed = require("../opportunities.json");

const engine = process.env.RADAR_BROWSER || "chromium";
const root = path.join(__dirname, "..");
const types = { html: "text/html", css: "text/css", js: "text/javascript", json: "application/json" };
const server = http.createServer((req, res) => {
  const pathname = new URL(req.url, "http://localhost").pathname;
  const file = pathname === "/" ? "index.html" : pathname.slice(1);
  if (!/^[\w-]+\.(html|css|js|json)$/.test(file) || !fs.existsSync(path.join(root, file))) {
    return res.writeHead(404).end();
  }
  res.writeHead(200, { "Content-Type": types[file.split(".").pop()] + "; charset=utf-8" });
  res.end(fs.readFileSync(path.join(root, file)));
});
let browser, origin;
before(async () => {
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  origin = "http://127.0.0.1:" + server.address().port;
  const options = engine === "chromium" ? { executablePath: process.env.RADAR_CHROMIUM } : {};
  browser = await playwright[engine].launch(options);
});
after(async () => {
  await browser?.close();
  server.close();
});

const locale = { locale: "zh-HK", timezoneId: "Asia/Hong_Kong" };
async function newPage(t, options = {}, sharedContext = null) {
  const page = sharedContext ? await sharedContext.newPage() : await browser.newPage({ ...locale, ...options });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.setDefaultTimeout(7000);
  await page.route("**/*", route => new URL(route.request().url()).origin === origin
    ? route.continue() : route.abort());
  t.after(async () => {
    await page.close();
    assert.deepEqual(errors, []);
  });
  return page;
}

async function home(page, day = feed.lastUpdated) {
  await page.clock.setFixedTime(new Date(day + "T01:00:00+08:00"));
  await page.goto(origin + "/");
  await page.locator(".card").first().waitFor();
}

async function focused(page, id) {
  await page.waitForFunction(expected => document.activeElement.id === expected, id);
}

test("real homepage, keyboard details, saved items and focus after removal", async t => {
  const page = await newPage(t);
  await home(page);
  assert.equal(await page.locator(".card").count(), feed.opportunities.length);
  assert.equal(await page.locator("#lastUpdated").textContent(), feed.lastUpdated);
  const entry = feed.opportunities.find(item => !item.deadlineType);
  const open = page.locator("#card-" + entry.id);
  await open.press("Enter");
  await focused(page, "closeDetailModal");
  assert.equal(await page.getByRole("dialog", { name: entry.title }).count(), 1);
  assert.equal(await page.locator("#modalSourceLink").getAttribute("href"), entry.url);
  assert.equal(await page.locator("#modalIcsBtn").isVisible(), true);
  await page.evaluate(() => document.querySelector("#searchInput").focus());
  await focused(page, "closeDetailModal");
  await page.locator("#modalSaveBtn").press("Space");
  assert.equal(await page.locator("#modalSaveBtn").getAttribute("aria-pressed"), "true");
  await page.keyboard.press("Escape");
  await focused(page, "card-" + entry.id);
  await page.reload();
  await page.locator('[data-view="saved"]').click();
  await open.waitFor();
  assert.equal(await page.locator(".card").count(), 1);
  await page.locator("#searchInput").fill("no matches for this search");
  await page.locator("#resetFilters").press("Enter");
  await focused(page, "searchInput");
  assert.equal(await page.locator("#searchInput").inputValue(), "");
  const save = page.locator("#save-" + entry.id);
  assert.equal(await save.getAttribute("title"), "取消收藏");
  assert.equal(await save.getAttribute("aria-describedby"), "card-" + entry.id);
  await save.press("Enter");
  await focused(page, "searchInput");
  assert.equal(await page.locator("#savedCount").textContent(), "0");
  assert.equal(await page.locator(".card").count(), 0);
});

test("category buttons and preference controls expose their selected state", async t => {
  const page = await newPage(t);
  await home(page);
  await page.locator('[data-category="獎學金"]').press("Space");
  assert.equal(await page.locator(".pill[aria-pressed=true]").getAttribute("data-category"), "獎學金");
  await page.locator("#openPrefsBtn").press("Enter");
  await focused(page, "closePrefsModal");
  await page.locator('[data-year="Year 2"]').press("Space");
  await page.locator('[data-tag="AI"]').press("Space");
  assert.equal(await page.locator('#yearOptions [aria-pressed="true"]').textContent(), "Year 2");
  assert.equal(await page.locator('#tagOptions [aria-pressed="true"]').textContent(), "AI");
  await page.locator("#savePrefsBtn").press("Enter");
  await focused(page, "openPrefsBtn");
  await page.locator("#editPrefsInline").press("Enter");
  await page.keyboard.press("Escape");
  await focused(page, "editPrefsInline");
  await page.locator("#editPrefsInline").press("Enter");
  await page.locator("#clearPrefsBtn").click();
  await page.keyboard.press("Escape");
  await focused(page, "openPrefsBtn");
  assert.equal(await page.locator("#prefBanner").isVisible(), false);
});

test("campus notices remain separate in search, sorting, details and calendar", async t => {
  const page = await newPage(t);
  await home(page, "2026-12-28");
  const campus = feed.opportunities.filter(row => row.campusExamples);
  const expired = row => row.deadline && row.deadline < "2026-12-28";
  const notices = campus.filter(row => !expired(row)).map(row => row.id).sort();
  const closedNominations = campus.filter(expired).map(row => row.id).sort();
  const archives = feed.opportunities.filter(expired).map(row => row.id);
  const pending = feed.opportunities.filter(row => row.deadlineType === "unknown").map(row => row.id);
  const query = page.getByRole("searchbox", { name: "搜尋機會、院校或機構" });
  await query.fill("cuhk");
  assert.ok(await page.locator("#card-inno-tech-scholarship-2027").isVisible());
  await query.fill("  ＨＫＢＵ　匯豐香港  ");
  assert.deepEqual(await page.locator(".card").evaluateAll(cards => cards.map(c => c.dataset.id)),
    ["hsbc-hk-scholarship-2027"]);
  await query.fill("");
  for (const sort of ["soonest", "latest"]) {
    await page.locator("#sortSelect").selectOption(sort);
    const ordered = await page.locator(".card").evaluateAll(cards => cards.map(c => c.dataset.id));
    const archiveStart = ordered.length - archives.length;
    const pendingStart = archiveStart - pending.length;
    assert.deepEqual(ordered.slice(pendingStart, archiveStart).sort(), pending.slice().sort());
    assert.deepEqual(ordered.slice(pendingStart - notices.length, pendingStart).sort(), notices);
    assert.deepEqual(ordered.slice(archiveStart).sort(), archives.slice().sort());
  }
  for (const row of campus) {
    const card = page.locator('[data-id="' + row.id + '"]');
    assert.match(await card.locator(".days-pill").textContent(), /^(按院校截止|提名已截止)$/);
    await card.locator(".card-title").click();
    assert.equal(await page.locator("#modalSourceLink").getAttribute("href"), row.url);
    assert.equal(await page.locator("#modalIcsBtn").isVisible(), false);
    const links = await page.locator("#modalDeadline a").evaluateAll(list =>
      list.map(a => [a.getAttribute("href"), a.textContent]));
    assert.deepEqual(links, row.campusExamples.map(c => [c.url, c.label + " ↗"]));
    if (row.deadlineType === "nomination") {
      assert.match(await page.locator("#modalDeadline").textContent(), /只適用於大學/);
    }
    await page.keyboard.press("Escape");
    await focused(page, "card-" + row.id);
  }
  await page.locator('[data-view="calendar"]').click();
  const group = page.locator(".calendar-group").filter({ has: page.getByRole("heading", { name: /校內申請/ }) });
  assert.match(await group.locator("h2").textContent(), /校內/);
  const listed = await group.locator("[data-open-id]").evaluateAll(buttons => buttons.map(b => b.dataset.openId));
  assert.deepEqual(listed.sort(), notices);
  assert.equal(await group.locator("[data-ics-id]").count(), 0);
  const closed = page.locator(".calendar-group").filter({ has: page.getByRole("heading", { name: /提名已截止/ }) });
  assert.deepEqual(await closed.locator("[data-open-id]").evaluateAll(buttons =>
    buttons.map(b => b.dataset.openId).sort()), closedNominations);
  assert.equal(await closed.locator("[data-ics-id]").count(), 0);
  const reminders = feed.opportunities.filter(row => !row.deadlineType && !expired(row) && row.verifiedOn <= "2026-12-28").map(row => row.id);
  assert.deepEqual(await page.locator("[data-ics-id]").evaluateAll(buttons =>
    buttons.map(b => b.dataset.icsId).sort()), reminders.sort());
  const entry = group.locator(".calendar-item").filter({ has: page.locator("#open-inno-tech-scholarship-2027") });
  await entry.locator("summary").press("Enter");
  assert.match(await entry.locator(".campus-links li").first().innerText(), /中大[\s\S]*12月28日/);
  await entry.locator("[data-open-id]").press("Enter");
  await focused(page, "closeDetailModal");
  assert.equal(await page.locator("#modalIcsBtn").isVisible(), false);
  await page.locator("#closeDetailModal").click();
  await focused(page, "open-inno-tech-scholarship-2027");
});

test("recommendations do not let tag matches override year, audience or closed status", async t => {
  const page = await newPage(t);
  const row = {
    ...feed.opportunities.find(item => !item.deadlineType), deadline: feed.lastUpdated,
    tags: ["AI", "科技", "創業", "ESG", "商業", "海外交流", "社會服務", "工程"]
  };
  const opportunities = [
    { ...row, id: "closed", deadline: "2026-12-27", years: ["Year 1"] },
    { ...row, id: "other-year", years: ["Year 2"] },
    { ...row, id: "schools", years: [], recommend: false },
    { ...row, id: "open", deadline: "2027-06-30", years: [], tags: [] }
  ];
  await page.route("**/opportunities.json", route => route.fulfill({ json: { opportunities } }));
  await home(page);
  await page.locator("#openPrefsBtn").click();
  await page.locator('[data-year="Year 1"]').click();
  for (const chip of await page.locator("[data-tag]").all()) await chip.click();
  await page.locator("#savePrefsBtn").click();
  assert.equal(await page.locator(".card").first().getAttribute("data-id"), "open");
  assert.equal(await page.locator(".card").last().getAttribute("data-id"), "closed");
  assert.equal(await page.locator(".card").count(), 4);
  for (const [sort, first] of [["soonest", "other-year"], ["latest", "open"]]) {
    await page.locator("#sortSelect").selectOption(sort);
    assert.equal(await page.locator(".card").first().getAttribute("data-id"), first);
    assert.equal(await page.locator(".card").last().getAttribute("data-id"), "closed");
  }
  await page.locator('[data-view="calendar"]').click();
  assert.match(await page.locator(".calendar-month").last().textContent(), /已截止/);
  assert.equal(await page.locator("[data-open-id]").last().getAttribute("data-open-id"), "closed");
});

test("HTTP errors, broken JSON and empty feeds stay visible across views and allow retry", async t => {
  const page = await newPage(t);
  const responses = [
    { status: 503, json: feed },
    { status: 200, body: "{", contentType: "application/json" },
    { status: 200, json: { opportunities: [] } }
  ];
  await page.route("**/opportunities.json", route =>
    responses.length ? route.fulfill(responses.shift()) : route.continue());
  await page.goto(origin + "/");
  const retry = page.locator("#retryFeed");
  await retry.waitFor();
  assert.equal(await page.locator("#resultCount").textContent(), "");
  assert.equal(await page.locator(".card").count(), 0);
  await page.locator("#searchInput").fill("CUHK");
  await page.locator('[data-view="calendar"]').click();
  assert.match(await page.locator("#feedStatus").innerText(), /未能載入/);
  await retry.press("Enter");
  await focused(page, "retryFeed");
  assert.match(await page.locator("#feedStatus").innerText(), /未能載入/);
  await retry.press("Enter");
  await focused(page, "retryFeed");
  assert.match(await page.locator("#feedStatus").innerText(), /暫時未有/);
  await retry.press("Enter");
  await page.locator(".calendar-item").first().waitFor();
  assert.equal(await page.locator("#feedNotice").isVisible(), false);
  assert.equal(await page.locator(".calendar-item").count(), feed.opportunities.length);
  await page.locator("#brandHome").click();
  assert.equal(await page.locator("#searchInput").inputValue(), "CUHK");
  assert.ok(await page.locator("#card-inno-tech-scholarship-2027").isVisible());
});

test("a stalled request times out without presenting an empty search", async t => {
  const page = await newPage(t);
  await page.clock.install({ time: new Date("2026-12-27T17:00:00Z") });
  let stalled;
  await page.route("**/opportunities.json", route => { stalled = route; }, { times: 1 });
  const request = page.waitForRequest("**/opportunities.json");
  await page.goto(origin + "/", { waitUntil: "domcontentloaded" });
  await request;
  await page.locator('[data-view="saved"]').click();
  assert.equal(await page.locator(".empty-state").count(), 0);
  assert.match(await page.locator("#feedStatus").innerText(), /載入機會中/);
  await page.clock.fastForward(13000);
  await page.locator("#retryFeed").waitFor();
  await stalled.abort();
  await page.locator("#retryFeed").press("Enter");
  await page.locator(".empty-state").waitFor();
  await focused(page, "searchInput");
  assert.equal(await page.locator('[aria-current="page"]').getAttribute("data-view"), "saved");
});

test("partial data keeps valid rows, renders text literally and retries safely", async t => {
  const page = await newPage(t);
  const row = {
    ...feed.opportunities.find(item => item.deadlineType === "campus"),
    title: 'A & B <em>學生</em> "2027"', summary: "<span>說明</span>",
    campusExamples: [{ label: "<b>院校</b>", url: "https://example.edu/notice?a=1&b=2" }]
  };
  let calls = 0;
  await page.route("**/opportunities.json", route => {
    if (++calls === 1) return route.fulfill({ json: {
      opportunities: [row, null, row, { ...row, id: "invalid", url: "data:text/plain,test" }]
    } });
    if (calls === 2) return route.abort();
    return route.continue();
  });
  await home(page);
  assert.equal(await page.locator(".card").count(), 1);
  assert.equal(await page.locator(".card-open").textContent(), row.title);
  assert.equal(await page.locator(".card-summary").textContent(), row.summary);
  assert.match(await page.locator("#feedStatus").innerText(), /3 項/);
  await page.locator(".card-open").click();
  assert.equal(await page.locator("#modalDeadline a").textContent(), "<b>院校</b> ↗");
  assert.equal(await page.locator("#modalDeadline a").getAttribute("href"), row.campusExamples[0].url);
  await page.keyboard.press("Escape");
  await page.locator("#retryFeed").press("Enter");
  await page.getByText(/保留上次載入/).waitFor();
  assert.equal(await page.locator(".card").count(), 1);
  await page.locator("#retryFeed").press("Enter");
  await page.locator("#feedNotice").waitFor({ state: "hidden" });
  assert.equal(await page.locator(".card").count(), feed.opportunities.length);
});

test("small screens and enlarged text keep the page and dialog controls reachable", async t => {
  const page = await newPage(t, { hasTouch: true, reducedMotion: "reduce" });
  await home(page);
  const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
  for (const [width, height] of [[320, 640], [375, 667], [844, 390], [768, 1024], [1280, 800]]) {
    await page.setViewportSize({ width, height });
    await page.locator('[data-view="explore"]').tap();
    assert.ok(await fits(), "explore width " + width);
    await page.locator("#card-hsbc-global-scholarship-2027").tap();
    await page.locator("#modalSaveBtn").scrollIntoViewIfNeeded();
    assert.ok(await page.locator("#detailModal .modal-card").evaluate(card =>
      card.scrollWidth <= card.clientWidth && card.clientHeight <= innerHeight));
    await page.locator("#closeDetailModal").tap();
    await page.locator('[data-view="calendar"]').tap();
    assert.ok(await fits(), "calendar width " + width);
    assert.equal(await page.evaluate(() => scrollY), 0);
  }
  await page.setViewportSize({ width: 375, height: 680 });
  await page.addStyleTag({ content: "html { font-size: 150% }" });
  assert.ok(await fits(), "calendar with enlarged text");
  await page.locator("#openPrefsBtn").tap();
  await page.locator("#savePrefsBtn").scrollIntoViewIfNeeded();
  await page.locator("#closePrefsModal").tap();
  await page.locator('[data-view="explore"]').tap();
  assert.ok(await fits(), "cards with enlarged text");
});

test("axe checks explore, detail, preferences, calendar and planner at 320px", async t => {
  const page = await newPage(t, { viewport: { width: 320, height: 700 } });
  await home(page);
  await page.addScriptTag({ path: require.resolve("axe-core/axe.min.js") });
  async function check(view) {
    const violations = await page.evaluate(async () => {
      const results = await axe.run({ runOnly: {
        type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"]
      } });
      return results.violations.map(v => [v.id, v.nodes.map(n => n.target)]);
    });
    assert.deepEqual(violations, [], view);
  }
  await check("explore");
  await page.locator("#card-inno-tech-scholarship-2027").click();
  await check("detail");
  await page.locator("#modalSaveBtn").click();
  await page.locator("#modalPlanBtn").click();
  await check("progress editor over details");
  await page.keyboard.press("Escape");
  await page.locator("#planModal").waitFor({ state: "hidden" });
  await page.keyboard.press("Escape");
  await page.locator("#openPrefsBtn").click();
  await check("preferences");
  await page.keyboard.press("Escape");
  await page.locator('[data-view="calendar"]').click();
  await check("calendar");
  await page.locator('[data-view="saved"]').click();
  await check("saved list");
  await page.locator("#openBackupBtn").click();
  await check("backup");
});

test("campus search keeps each GPA with its own school and keyboard choice", async t => {
  const page = await newPage(t, { viewport: { width: 320, height: 640 } });
  await home(page);
  const search = page.locator("#searchInput");
  await search.fill("HKBU 3.70 HSBC Global");
  assert.equal(await page.locator(".card").count(), 0);
  await search.fill("ＨＫＢＵ 3.40 HSBC Global");
  const id = "hsbc-global-scholarship-2027";
  const card = page.locator('[data-id="' + id + '"]');
  assert.equal(await page.locator(".card").count(), 1);
  assert.match(await card.locator(".deadline-date").innerText(), /浸大.*1月8日 18:00/);
  await card.locator(".card-open").press("Enter");
  await focused(page, "closeDetailModal");
  const picker = page.getByRole("combobox", { name: "選擇院校公告" });
  await page.keyboard.press("Tab");
  await focused(page, "campusSelect");
  const notice = page.locator("#modalDeadline li:visible");
  assert.equal(await notice.count(), 1);
  assert.match(await notice.innerText(), /浸大[\s\S]*2025\/26.*3\.40/);
  assert.match(await notice.locator("a").getAttribute("href"), /^https:\/\/sa\.hkbu\.edu\.hk\//);
  await picker.press("End");
  await page.keyboard.press("Shift+Tab");
  await focused(page, "closeDetailModal");
  assert.match(await notice.innerText(), /理大[\s\S]*2026\/27.*3\.70/);
  assert.match(await notice.locator("a").getAttribute("href"), /^https:\/\/www\.polyu\.edu\.hk\//);
  await page.keyboard.press("Escape");
  await focused(page, "card-" + id);
  await search.fill("");
  await page.locator("#card-" + id).press("Enter");
  assert.equal(await picker.inputValue(), "");
  assert.equal(await notice.count(), 4);
});

test("touch and enlarged text keep date cautions and source links readable", async t => {
  const page = await newPage(t, { viewport: { width: 320, height: 650 }, hasTouch: true });
  await home(page, "2026-12-28");
  await page.addStyleTag({ content: "html { font-size: 150% }" });
  await page.locator("#card-inno-tech-scholarship-2027").tap();
  const notice = page.locator("#modalDeadline li:visible");
  const picker = page.getByRole("combobox", { name: "選擇院校公告" });
  assert.ok((await picker.boundingBox()).height >= 44);
  await picker.selectOption({ label: "理大（PolyU）" });
  assert.match(await notice.innerText(), /最遲聯絡日.*1月8日.*較早/);
  assert.match(await notice.innerText(), /唔接受直接申請/);
  assert.doesNotMatch(await notice.innerText(), /CUWebForm/);
  await picker.selectOption({ label: "中大（CUHK）" });
  assert.match(await notice.innerText(), /今日截止.*未列時刻/);
  assert.match(await notice.innerText(), /CUWebForm/);
  assert.equal(await page.locator("#modalIcsBtn").isVisible(), false);
  const dialog = page.locator("#detailModal .modal-card");
  await page.locator("#modalSourceLink").scrollIntoViewIfNeeded();
  assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  await page.locator("#closeDetailModal").tap();
  await page.locator("#card-hkstp-summer-internship-2027").tap();
  const source = page.locator("#modalVerification");
  assert.match(await source.innerText(), /中文列為優勢/);
  assert.match(await source.locator("a").getAttribute("href"), /^https:\/\/careers\.hkstp\.org\//);
  assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
});

test("unknown, archived and not-yet-open dates have distinct card and calendar states", async t => {
  const page = await newPage(t);
  await home(page);
  const hkpc = "hkpc-summer-innotalent-2027";
  for (const [id, expected] of [
    [hkpc, "日期待確認"], ["gs1-iot-data-hackathon-2027", "已截止"],
    ["hk-ai-challenge-2027", "未開放報名"]
  ]) {
    await page.locator("#card-" + id).press("Enter");
    assert.equal(await page.locator("#modalBadges .days-pill").textContent(), expected);
    if (id === hkpc) {
      const note = await page.locator("#modalDeadline").innerText();
      assert.match(note, /3 月底.*額滿/);
      assert.doesNotMatch(note, /3月31日/);
    }
    if (expected === "未開放報名") assert.match(await page.locator("#modalDeadline").innerText(), /2月1日 開放/);
    else assert.equal(await page.locator("#modalIcsBtn").isVisible(), false);
    await page.keyboard.press("Escape");
  }
  await page.locator('[data-view="calendar"]').click();
  const group = page.locator(".calendar-group").filter({ has: page.locator("#open-" + hkpc) });
  assert.match(await group.locator("h2").innerText(), /日期待確認/);
  assert.equal(await group.locator("[data-ics-id]").count(), 0);
  assert.equal(await page.locator('[data-ics-id="gs1-iot-data-hackathon-2027"]').count(), 0);
});

test("an older check, unavailable source and missing eligibility never inherit another record's claims", async t => {
  const page = await newPage(t);
  const row = feed.opportunities.find(item => item.id === "hkpc-summer-innotalent-2027");
  const opportunities = [
    { ...row, id: "old", verifiedOn: "2026-11-30" },
    { ...row, id: "missing", url: null, sourceNote: "等候主辦方更新", verifiedOn: undefined, eligibility: undefined },
    { ...row, id: "undated", verifiedOn: undefined },
    { ...row, id: "broken", extraSource: { label: "查證", url: "javascript:void(0)" } }
  ];
  await page.route("**/opportunities.json", route =>
    route.fulfill({ json: { lastUpdated: "2026-12-28", opportunities } }));
  await home(page);
  assert.equal(await page.locator(".card").count(), 3);
  assert.match(await page.locator("#feedStatus").innerText(), /1 項/);
  await page.locator("#card-old").press("Enter");
  assert.match(await page.locator("#modalVerification").innerText(), /2026-11-30/);
  assert.equal(await page.locator("#modalSourceLink").getAttribute("href"), row.url);
  await page.keyboard.press("Escape");
  await page.locator("#card-missing").press("Enter");
  assert.match(await page.locator("#modalVerification").innerText(), /官方來源待補[\s\S]*等候主辦方/);
  assert.equal(await page.locator("#modalSourceLink").getAttribute("href"), null);
  assert.equal(await page.locator("#modalSourceLink").isVisible(), false);
  assert.match(await page.locator("#modalEligibility").innerText(), /未列申請資格/);
  await page.locator("#modalSaveBtn").press("Enter");
  await page.keyboard.press("Escape");
  await page.locator("#card-undated").press("Enter");
  assert.match(await page.locator("#modalVerification").innerText(), /未有核對日期/);
  assert.equal(await page.locator("#modalSourceLink").getAttribute("href"), row.url);
});

test("an open detail updates past noon in Hong Kong without a reload or lost focus", async t => {
  const page = await newPage(t, { timezoneId: "America/Los_Angeles" });
  await page.clock.install({ time: new Date("2027-02-14T03:59:05Z") });
  await page.goto(origin + "/");
  const id = "hkstp-summer-internship-2027";
  await page.locator("#card-" + id).press("Enter");
  const reminder = page.locator("#modalIcsBtn");
  await reminder.focus();
  assert.equal(await reminder.isVisible(), true);
  await page.clock.fastForward(65000);
  await page.locator("#modalIcsBtn").waitFor({ state: "hidden" });
  assert.match(await page.locator("#modalBadges").innerText(), /已截止/);
  await focused(page, "modalSaveBtn");
  await page.keyboard.press("Escape");
  await focused(page, "card-" + id);
  await page.locator('[data-view="calendar"]').click();
  assert.equal(await page.locator('[data-ics-id="' + id + '"]').count(), 0);
});

test("a GMT deadline remains available after local midnight and downloads the correct Hong Kong day", async t => {
  const page = await newPage(t, { timezoneId: "America/New_York" });
  await page.clock.setFixedTime(new Date("2027-02-28T19:00:00Z"));
  await page.goto(origin + "/");
  await page.locator("#card-hult-prize-2027").press("Enter");
  assert.match(await page.locator("#modalBadges").innerText(), /今日截止/);
  assert.match(await page.locator("#modalDeadline").innerText(), /3月1日 07:59/);
  const pending = page.waitForEvent("download");
  await page.locator("#modalIcsBtn").click();
  const download = await pending;
  assert.equal(download.suggestedFilename(), "hult-prize-2027.ics");
  const text = fs.readFileSync(await download.path(), "utf8").replace(/\r\n /g, "");
  assert.match(text, /DTSTART;VALUE=DATE:20270301\r\nDTEND;VALUE=DATE:20270302/);
  assert.match(text, /截止時間（香港）：07:59/);
  assert.ok(text.includes("23:59 GMT"));
});

test("at the campus cutoff the selected notice keeps focus and other schools stay unconfirmed", async t => {
  const page = await newPage(t, { viewport: { width: 375, height: 667 }, timezoneId: "Europe/London" });
  await page.clock.install({ time: new Date("2027-01-08T09:59:02Z") });
  await page.goto(origin + "/");
  const id = "hsbc-global-scholarship-2027";
  await page.locator('[data-view="calendar"]').press("Enter");
  const entry = page.locator(".calendar-item").filter({ has: page.locator("#open-" + id) });
  await entry.locator("summary").press("Enter");
  await entry.locator("[data-open-id]").press("Enter");
  await page.locator("#campusSelect").selectOption({ label: "浸大（HKBU）" });
  const source = page.locator("#modalDeadline li:visible a");
  await source.focus();
  assert.match(await page.locator("#modalBadges").innerText(), /按院校截止/);
  await page.clock.fastForward(65000);
  assert.match(await page.locator("#modalBadges").innerText(), /所列校期已過/);
  assert.equal(await source.count(), 1);
  assert.equal(await source.evaluate(link => document.activeElement === link), true);
  assert.match(await source.innerText(), /HKBU/);
  assert.match(await page.locator("#modalDeadline li:visible").innerText(), /已截止.*18:00/);
  assert.equal(await page.locator("#modalIcsBtn").isVisible(), false);
  await page.keyboard.press("Escape");
  await focused(page, "open-" + id);
  const heading = page.locator(".calendar-group").filter({ has: entry }).locator("h2");
  assert.match(await heading.innerText(), /其他院校請另查/);
  assert.ok(await entry.locator("details").evaluate(el => el.open));
});

test("a programme with limited source availability provides an independent campus link", async t => {
  const page = await newPage(t);
  await home(page);
  await page.locator("#card-hkrrls-ip-creation-2027").press("Enter");
  const alternate = page.getByRole("link", { name: /UOW College Hong Kong/ });
  assert.equal(await alternate.getAttribute("href"),
    "https://www.uowchk.edu.hk/current-students/student-services/the-student-centre/external-opportunities/#tab-136555");
  assert.match(await alternate.getAttribute("rel"), /noopener/);
  assert.match(await page.locator("#modalSourceLink").getAttribute("href"), /^https:\/\/hkrrls-award\.hk\//);
  await page.keyboard.press("Escape");
  await page.locator("#card-hkpc-summer-innotalent-2027").press("Enter");
  assert.equal(await page.locator("#modalVerification a").count(), 0);
});

const backupKey = "radarhk_feed_v1:/opportunities.json";
const mobile = { hasTouch: true, viewport: { width: 320, height: 640 } };

async function holdNextFeed(page) {
  let capture;
  const request = new Promise(resolve => { capture = resolve; });
  await page.route("**/opportunities.json", route => { capture(route); }, { times: 1 });
  return { request };
}

test("a failed data request keeps a dated copy, one saved item and a caution in the download", async t => {
  const page = await newPage(t, mobile);
  const id = "hult-prize-2027";
  await home(page);
  await page.locator("#searchInput").fill("Hult");
  await page.locator("#save-" + id).tap();
  const saved = await page.evaluate(key => JSON.parse(localStorage.getItem(key)), backupKey);
  assert.deepEqual(saved, { lastUpdated: feed.lastUpdated, opportunities: feed.opportunities });
  await page.clock.setFixedTime(new Date("2027-02-20T00:00:00Z"));
  await page.route("**/opportunities.json", route => route.abort(), { times: 1 });
  await page.reload();
  await page.locator("#retryFeed").waitFor();
  assert.match(await page.locator("#feedStatus").innerText(), new RegExp(feed.lastUpdated + ".*清單副本.*可能已過時"));
  assert.equal(await page.locator(".card").count(), feed.opportunities.length);
  await page.locator('[data-view="saved"]').tap();
  assert.equal(await page.locator(".card").count(), 1);
  assert.match(await page.locator(".card .check-date").innerText(), /54 日前/);
  await page.locator("#card-" + id).press("Enter");
  assert.match(await page.locator("#modalUpdate").innerText(), /可能已過時/);
  assert.ok(await page.locator("#detailModal .modal-card").evaluate(c => c.scrollWidth <= c.clientWidth + 1));
  const pending = page.waitForEvent("download");
  await page.locator("#modalIcsBtn").tap();
  const download = await pending;
  const text = fs.readFileSync(await download.path(), "utf8").replace(/\r\n /g, "");
  assert.match(text, /清單副本.*可能已過時/);
  assert.match(text, /DTSTART;VALUE=DATE:20270301\r\nDTEND;VALUE=DATE:20270302/);
  await page.keyboard.press("Escape");
  await focused(page, "card-" + id);
  await page.locator("#retryFeed").press("Enter");
  await page.locator("#feedNotice").waitFor({ state: "hidden" });
  await focused(page, "searchInput");
  assert.equal(await page.locator(".card").count(), 1);
  await page.locator("#card-" + id).press("Enter");
  assert.equal(await page.locator("#modalUpdate").innerText(), "");
});

test("a slow mobile refresh preserves the search and replaces the open deadline, source and export", async t => {
  const page = await newPage(t, mobile);
  await page.clock.install({ time: new Date(feed.lastUpdated + "T00:00:00Z") });
  await page.goto(origin + "/");
  const row = feed.opportunities.find(item => item.id === "hkrrls-ip-creation-2027");
  const open = page.locator("#card-" + row.id);
  await open.waitFor();
  const hold = await holdNextFeed(page);
  await page.reload({ waitUntil: "domcontentloaded" });
  const request = await hold.request;
  await page.locator("#searchInput").fill("HKRRLS");
  await page.locator('[data-category="比賽"]').tap();
  await page.clock.fastForward(3000);
  await open.waitFor();
  assert.match(await page.locator("#feedStatus").innerText(), /仍在載入.*清單副本/);
  assert.equal(await page.locator("#retryFeed").isVisible(), false);
  await open.press("Enter");
  await page.locator("#modalIcsBtn").focus();
  const revised = { ...row, title: "HKRRLS 新公告", deadline: "2026-12-27",
    url: "https://example.org/update", extraSource: undefined, sourceNote: undefined };
  await request.fulfill({ json: { ...feed, opportunities: [revised] } });
  await page.getByRole("dialog", { name: revised.title }).waitFor();
  await focused(page, "modalSaveBtn");
  assert.equal(await page.locator("#modalIcsBtn").isVisible(), false);
  assert.match(await page.locator("#modalUpdate").innerText(), /更新咗/);
  assert.equal(await page.locator("#modalSourceLink").getAttribute("href"), revised.url);
  assert.equal(await page.locator("#modalVerification a").count(), 0);
  assert.match(await page.locator("#modalBadges").innerText(), /已截止/);
  await page.keyboard.press("Escape");
  await focused(page, "card-" + row.id);
  assert.equal(await page.locator("#searchInput").inputValue(), "HKRRLS");
  assert.equal(await page.locator(".pill[aria-pressed=true]").getAttribute("data-category"), "比賽");
  assert.equal(await page.locator(".card .days-pill").innerText(), "已截止");
  assert.equal(await page.locator("#feedNotice").isVisible(), false);
});

test("a valid empty update closes the withdrawn item and prevents its offline return", async t => {
  const page = await newPage(t);
  const id = "hkrrls-ip-creation-2027";
  await home(page);
  await page.locator("#save-" + id).press("Enter");
  await page.route("**/opportunities.json", r => r.abort(), { times: 1 });
  await page.reload();
  await page.locator("#retryFeed").waitFor();
  const hold = await holdNextFeed(page);
  await page.locator("#retryFeed").press("Enter");
  const retry = await hold.request;
  await page.locator("#card-" + id).press("Enter");
  await focused(page, "closeDetailModal");
  await retry.fulfill({ json: { lastUpdated: feed.lastUpdated, opportunities: [] } });
  await page.locator("#detailModal").waitFor({ state: "hidden" });
  await focused(page, "feedStatus");
  assert.match(await page.locator("#feedStatus").innerText(), /暫時未列出.*暫時未有機會/);
  assert.equal(await page.locator(".card").count(), 0);
  assert.equal(await page.evaluate(key => localStorage.getItem(key), backupKey), null);
  await page.route("**/opportunities.json", r => r.abort(), { times: 1 });
  await page.reload();
  await page.locator("#retryFeed").waitFor();
  assert.match(await page.locator("#feedStatus").innerText(), /未能載入/);
  assert.equal(await page.locator(".card").count(), 0);
  assert.equal(await page.locator("#savedCount").innerText(), "1");
});

test("partial replies cannot replace a complete copy and unsafe storage is never rendered", async t => {
  const page = await newPage(t);
  await home(page);
  const row = feed.opportunities[0];
  const damaged = { ...feed, opportunities: [row, { ...row, id: "bad", url: "https://127.0.0.1/" }] };
  await page.route("**/opportunities.json", r => r.fulfill({ json: damaged }), { times: 1 });
  await page.reload();
  await page.locator("#retryFeed").waitFor();
  assert.equal(await page.locator(".card").count(), 1);
  const backup = await page.evaluate(key => JSON.parse(localStorage.getItem(key)), backupKey);
  assert.deepEqual(backup.opportunities, feed.opportunities);
  await page.evaluate(([key, bad]) => localStorage.setItem(key, JSON.stringify(bad)), [backupKey, damaged]);
  await page.route("**/opportunities.json", r => r.fulfill({ status: 503 }), { times: 1 });
  await page.reload();
  await page.locator("#retryFeed").waitFor();
  assert.equal(await page.locator(".card").count(), 0);
  assert.match(await page.locator("#feedStatus").innerText(), /未能載入/);
  await page.locator("#retryFeed").press("Enter");
  await page.locator("#feedNotice").waitFor({ state: "hidden" });
  assert.equal(await page.locator(".card").count(), feed.opportunities.length);
});

test("a delayed update keeps the chosen school when the same list is reordered", async t => {
  const page = await newPage(t, mobile);
  const award = feed.opportunities.find(row => row.id === "hsbc-global-scholarship-2027");
  const school = award.campusExamples.find(c => c.label.includes("HKBU"));
  await page.route("**/opportunities.json", r =>
    r.fulfill({ json: { ...feed, opportunities: [award, null] } }), { times: 1 });
  await home(page);
  const hold = await holdNextFeed(page);
  await page.locator("#retryFeed").press("Enter");
  const pending = await hold.request;
  await page.locator("#card-" + award.id).press("Enter");
  const picker = page.locator("#campusSelect");
  await picker.selectOption({ label: school.label });
  await picker.focus();
  const reordered = { ...award, campusExamples: award.campusExamples.slice().reverse() };
  await pending.fulfill({ json: { ...feed, opportunities: [reordered] } });
  await page.locator("#feedNotice").waitFor({ state: "hidden" });
  await focused(page, "campusSelect");
  const notice = page.locator("#modalDeadline li:visible");
  assert.equal(await notice.count(), 1);
  assert.equal(await notice.locator("a").getAttribute("href"), school.url);
  assert.match(await notice.innerText(), /浸大[\s\S]*1月8日 18:00[\s\S]*3\.40/);
  assert.equal(await page.locator("#modalIcsBtn").isVisible(), false);
});

test("a missing script offers a working full reload instead of a broken data-only retry", async t => {
  const page = await newPage(t, mobile);
  await page.clock.setFixedTime(new Date("2026-12-28T00:00:00Z"));
  for (const script of ["app.js", "feed.js", "deadlines.js", "planner.js"]) {
    // Firefox can retry a failed speculative script request during the same navigation.
    const pattern = "**/" + script + "*";
    await page.route(pattern, r => r.abort());
    await page.goto(origin + "/");
    assert.equal(await page.locator("#retryFeed").isVisible(), false, script);
    const reload = page.getByRole("link", { name: "重新載入整頁" });
    assert.ok(await reload.isVisible(), script);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.unroute(pattern);
    await reload.press("Enter");
    await page.locator(".card").first().waitFor();
    assert.equal(await page.locator(".card").count(), feed.opportunities.length);
    assert.equal(await reload.isVisible(), false);
  }
});

test("denied backup storage leaves live cards, retries and bookmarks usable", async t => {
  const page = await newPage(t);
  await page.addInitScript(key => {
    for (const method of ["getItem", "setItem", "removeItem"]) {
      const original = Storage.prototype[method];
      Storage.prototype[method] = function (name, ...args) {
        if (name === key) throw new DOMException("Storage blocked", "QuotaExceededError");
        return original.call(this, name, ...args);
      };
    }
  }, backupKey);
  await home(page);
  const entry = feed.opportunities[0];
  await page.locator("#save-" + entry.id).press("Space");
  await page.route("**/opportunities.json", r => r.abort(), { times: 1 });
  await page.reload();
  await page.locator("#retryFeed").waitFor();
  assert.equal(await page.locator(".card").count(), 0);
  assert.match(await page.locator("#feedStatus").innerText(), /未能載入/);
  await page.locator('[data-view="saved"]').press("Enter");
  await page.locator("#retryFeed").press("Enter");
  await page.locator("#card-" + entry.id).waitFor();
  assert.equal(await page.locator(".card").count(), 1);
  assert.equal(await page.locator("#storageNotice").isVisible(), false);
});

test("bookmarks absent from the current feed stay distinct from an empty or filtered list", async t => {
  const page = await newPage(t, mobile);
  const row = feed.opportunities[0];
  await page.addInitScript(id => localStorage.setItem("radarhk_saved_ids_v1",
    JSON.stringify([id, "missing-record"])), row.id);
  await home(page);
  await page.locator('[data-view="saved"]').tap();
  assert.equal(await page.locator("#resultCount").innerText(), "1 個機會 · 1 項收藏未列出");
  await page.locator("#searchInput").fill("nothing-matches-this");
  assert.equal(await page.locator("#resultCount").innerText(), "0 個機會 · 1 項收藏未列出");
  await page.locator("#resetFilters").focus();
  await page.evaluate(() => {
    window.focusLog = [];
    document.addEventListener("focusin", e => window.focusLog.push(e.target.id));
  });
  await page.locator("#resetFilters").press("Enter");
  assert.deepEqual(await page.evaluate(() => window.focusLog), ["searchInput"]);
  await page.locator("#save-" + row.id).press("Space");
  await focused(page, "searchInput");
  assert.equal(await page.locator("#savedCount").innerText(), "1");
  assert.match(await page.locator(".empty-state").innerText(), /未列出.*1 個機會.*收藏仍然保留/);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
});

test("the asynchronous dialog close cannot hijack focus from the next card", async t => {
  const page = await newPage(t);
  await home(page);
  const [first, next] = feed.opportunities;
  await page.locator("#card-" + first.id).press("Enter");
  await page.locator("#modalSaveBtn").press("Enter");
  const target = await page.evaluate(id => new Promise(resolve => {
    const modal = document.getElementById("detailModal");
    modal.addEventListener("close", () => resolve(document.activeElement.id), { once: true });
    modal.close();
    document.getElementById(id).focus();
  }), "card-" + next.id);
  assert.equal(target, "card-" + next.id);
  await page.keyboard.press("Enter");
  await page.getByRole("dialog", { name: next.title }).waitFor();
  assert.equal(await page.locator("#modalSourceLink").getAttribute("href"), next.url);
  await page.keyboard.press("Escape");
  await focused(page, "card-" + next.id);
});

test("same-day ordering never guesses an unknown time and Hong Kong midnight retires the first reminder", async t => {
  const page = await newPage(t, { ...mobile, timezoneId: "America/New_York" });
  await page.clock.install({ time: new Date("2026-12-31T15:59:05Z") });
  const opportunities = [["none", undefined], ["late", "23:59"], ["early", "00:00"]]
    .map(([id, deadlineTime]) => ({ ...feed.opportunities[0], id, deadline: "2027-01-01", deadlineTime }));
  await page.route("**/opportunities.json", r => r.fulfill({ json: { ...feed, opportunities } }));
  await page.goto(origin + "/");
  await page.locator(".card").first().waitFor();
  for (const [order, expected] of [
    ["soonest", ["early", "late", "none"]], ["latest", ["late", "early", "none"]]
  ]) {
    await page.locator("#sortSelect").selectOption(order);
    assert.deepEqual(await page.locator(".card").evaluateAll(rows => rows.map(r => r.dataset.id)), expected);
  }
  await page.locator('[data-view="calendar"]').tap();
  assert.deepEqual(await page.locator("[data-open-id]").evaluateAll(rows =>
    rows.map(r => r.dataset.openId)), ["early", "late", "none"]);
  await page.locator('[data-ics-id="early"]').focus();
  await page.clock.fastForward(65000);
  await focused(page, "open-early");
  assert.deepEqual(await page.locator("[data-ics-id]").evaluateAll(rows =>
    rows.map(r => r.dataset.icsId)), ["late", "none"]);
  await page.locator("#open-none").press("Enter");
  assert.match(await page.locator("#modalDeadline").innerText(), /未列時刻/);
  assert.match(await page.locator("#modalBadges").innerText(), /今日截止/);
  assert.match(await page.locator("#modalVerification").innerText(), /4 日前/);
});

test("campus disclosure and school link focus survive calendar updates", async t => {
  const page = await newPage(t);
  await page.clock.install({ time: new Date("2027-01-08T09:59:04Z") });
  await page.goto(origin + "/");
  await page.locator('[data-view="calendar"]').press("Enter");
  const details = page.locator('details[data-campus-id="hsbc-global-scholarship-2027"]');
  const summary = details.locator("summary");
  await summary.press("Enter");
  await page.clock.fastForward(65000);
  assert.ok(await summary.evaluate(el => el === document.activeElement));
  const link = details.getByRole("link", { name: /HKBU/ });
  await link.focus();
  await page.clock.fastForward(6 * 3600000);
  assert.ok(await link.evaluate(el => el === document.activeElement));
  assert.ok(await details.evaluate(el => el.open));
});

test("a failed stylesheet does not expose unavailable reminders, retry or hidden views", async t => {
  const page = await newPage(t, mobile);
  await page.route("**/styles.css*", r => r.abort());
  await home(page);
  assert.equal(await page.locator("#feedNotice").isVisible(), false);
  await page.locator("#card-hsbc-global-scholarship-2027").press("Enter");
  assert.equal(await page.locator("#modalIcsBtn").isVisible(), false);
  await page.keyboard.press("Escape");
  await page.locator('[data-view="calendar"]').press("Enter");
  assert.equal(await page.locator(".calendar-item:visible").count(), feed.opportunities.length);
  assert.equal(await page.locator(".card:visible").count(), 0);
});

test("the previous list survives a timed-out request while the saved view stays usable", async t => {
  const page = await newPage(t, mobile);
  await page.clock.install({ time: new Date(feed.lastUpdated + "T00:00:00Z") });
  await page.goto(origin + "/");
  const id = feed.opportunities[0].id;
  await page.locator("#save-" + id).tap();
  const hold = await holdNextFeed(page);
  await page.reload({ waitUntil: "domcontentloaded" });
  const request = await hold.request;
  await page.locator('[data-view="saved"]').tap();
  await page.clock.fastForward(3500);
  await page.locator("#card-" + id).focus();
  assert.equal(await page.locator(".card").count(), 1);
  assert.match(await page.locator("#feedStatus").innerText(), /仍在載入.*清單副本/);
  await page.clock.fastForward(10000);
  await page.locator("#retryFeed").waitFor();
  await request.abort();
  await focused(page, "card-" + id);
  assert.match(await page.locator("#feedStatus").innerText(), /未能更新.*清單副本/);
  await page.locator("#retryFeed").press("Enter");
  await page.locator("#feedNotice").waitFor({ state: "hidden" });
  assert.equal(await page.locator(".card").count(), 1);
  await focused(page, "searchInput");
});

const applicationKey = "radarhk_applications_v1:/opportunities.json";
const legacyKey = "radarhk_saved_ids_v1";
const scholarship = "inno-tech-scholarship-2027";
const hult = "hult-prize-2027";
const hkbu = "浸大（HKBU）";
const polyu = "理大（PolyU）";
const note = '問學系攞推薦信 📄\n<img src="private"> & "測試"';
const readPlans = page => page.evaluate(key => JSON.parse(localStorage.getItem(key)), applicationKey);

async function savedWith(page, ids) {
  await page.addInitScript(({ key, ids }) => {
    if (localStorage.getItem(key) === null) localStorage.setItem(key, JSON.stringify(ids));
  }, { key: legacyKey, ids });
  await home(page);
  await page.locator('[data-view="saved"]').press("Enter");
}

async function downloadFrom(page, id) {
  const event = page.waitForEvent("download");
  await page.locator("#" + id).press("Enter");
  const file = await event;
  return { name: file.suggestedFilename(), buffer: fs.readFileSync(await file.path()) };
}

async function confirmAction(page, action, accept = false) {
  const event = page.waitForEvent("dialog");
  const done = action();
  const dialog = await event;
  assert.equal(dialog.type(), "confirm");
  if (accept) await dialog.accept();
  else await dialog.dismiss();
  await done;
  return dialog.message();
}

test("planner reads legacy IDs without writing and filters by progress with keyboard focus", async t => {
  const page = await newPage(t, mobile);
  const ids = [scholarship, hult, "withdrawn"];
  await savedWith(page, ids);
  assert.equal(await readPlans(page), null);
  assert.equal(await page.locator("#savedCount").textContent(), "3");
  assert.equal(await page.locator(".card").count(), 2);
  const requests = [];
  page.on("request", request => requests.push(request.url()));
  const edit = page.locator("#plan-" + scholarship);
  await edit.press("Enter");
  await focused(page, "closePlan");
  await page.keyboard.press("Tab");
  await focused(page, "planStage");
  await page.locator("#planStage").selectOption("checked");
  await page.locator("#planSchool").selectOption(polyu);
  const deadline = page.locator("#planDeadline");
  assert.match(await deadline.innerText(), /最遲聯絡日.*1月8日.*較早/);
  await page.locator("#planSchool").selectOption(hkbu);
  assert.match(await deadline.innerText(), /校內.*浸大.*1月18日[\s\S]*2月5日.*只適用於大學/);
  assert.doesNotMatch(await deadline.innerText(), /理大|1月8日/);
  await page.locator("#planNote").fill(note);
  await page.locator("#savePlanBtn").press("Enter");
  await focused(page, "plan-" + scholarship);
  assert.equal(await page.locator("#planNote").inputValue(), "");
  assert.match(await edit.innerText(), /已查資格.*有備註/);
  assert.equal(await page.locator('img[src="private"]').count(), 0);
  assert.deepEqual(requests, []);
  const result = await readPlans(page);
  assert.deepEqual(result.items[0], { id: scholarship, stage: "checked", school: hkbu, note });
  assert.equal(await page.evaluate(k => localStorage.getItem(k), legacyKey), JSON.stringify(ids));
  assert.deepEqual(await page.evaluate(k => JSON.parse(localStorage.getItem(k)), backupKey),
    { lastUpdated: feed.lastUpdated, opportunities: feed.opportunities });
  await page.reload();
  await page.locator('[data-view="saved"]').click();
  await page.locator("#planFilter").selectOption("checked");
  const date = page.locator(".card .deadline-date");
  assert.match(await date.innerText(), /浸大.*1月18日/);
  assert.equal(await page.locator("#unlistedPlans").isVisible(), false);
  await page.locator("#card-" + scholarship).press("Enter");
  assert.equal(await page.locator("#campusSelect option:checked").innerText(), hkbu);
  assert.equal(await page.locator("#modalIcsBtn").isVisible(), false);
  await page.keyboard.press("Escape");
  await page.locator("#searchInput").fill("PolyU");
  assert.match(await date.innerText(), /搜尋結果.*理大.*最遲聯絡日/);
  await edit.press("Enter");
  assert.equal(await page.locator("#planSchool").inputValue(), hkbu);
  assert.equal(await page.locator("#planNote").inputValue(), note);
  await page.locator("#planStage").selectOption("preparing");
  await page.locator("#savePlanBtn").press("Enter");
  await focused(page, "planFilter");
  await page.locator("#resetFilters").press("Enter");
  await focused(page, "searchInput");
  assert.equal(await page.locator("#planFilter").inputValue(), "");
  assert.equal(await page.locator(".card").count(), 2);
  await page.locator("#unlistedLabel").press("Enter");
  await page.locator("#plan-withdrawn").press("Enter");
  assert.match(await deadline.innerText(), /暫未列出/);
  await page.keyboard.press("Escape");
  await focused(page, "plan-withdrawn");
});

test("planner nested in details offers the viewed campus, protects drafts and confirms removal", async t => {
  const page = await newPage(t, mobile);
  await savedWith(page, [scholarship]);
  await page.locator("#card-" + scholarship).tap();
  await page.locator("#campusSelect").selectOption({ label: hkbu });
  const open = page.locator("#modalPlanBtn");
  await open.tap();
  assert.equal(await page.locator("#planSchool").inputValue(), hkbu);
  await page.keyboard.press("Escape");
  await focused(page, "modalPlanBtn");
  assert.equal(await readPlans(page), null);
  await open.press("Enter");
  await page.locator("#planNote").fill(note);
  const remove = () => page.locator("#removePlanBtn").press("Enter");
  assert.match(await confirmAction(page, remove), /未儲存/);
  assert.match(await confirmAction(page, () => page.keyboard.press("Escape")), /放棄/);
  assert.equal(await page.locator("#planNote").inputValue(), note);
  await page.locator("#planStage").selectOption("applied");
  await page.locator("#savePlanBtn").tap();
  await focused(page, "modalPlanBtn");
  assert.match(await open.innerText(), /已自行申請/);
  assert.equal((await readPlans(page)).items[0].school, hkbu);
  await page.locator("#campusSelect").selectOption({ label: polyu });
  await open.press("Enter");
  assert.equal(await page.locator("#planSchool").inputValue(), hkbu);
  await page.locator("#planNote").fill("新草稿");
  await confirmAction(page, () => page.keyboard.press("Escape"), true);
  await focused(page, "modalPlanBtn");
  assert.equal((await readPlans(page)).items[0].note, note);
  const bookmark = () => page.locator("#modalSaveBtn").press("Enter");
  await confirmAction(page, bookmark);
  assert.equal((await readPlans(page)).items.length, 1);
  await open.press("Enter");
  await confirmAction(page, remove, true);
  await focused(page, "modalSaveBtn");
  assert.equal(await open.isVisible(), false);
  assert.deepEqual((await readPlans(page)).items, []);
  await page.keyboard.press("Escape");
  await page.reload();
  await page.locator(".card").first().waitFor();
  assert.equal(await page.locator("#savedCount").innerText(), "0");
  assert.equal(await page.evaluate(k => localStorage.getItem(k), legacyKey), JSON.stringify([scholarship]));
});

test("planner downloads the whole list, previews a restore on another device and keeps local edits", async t => {
  const page = await newPage(t, mobile);
  await savedWith(page, [scholarship, hult, "withdrawn"]);
  await page.locator("#plan-" + scholarship).tap();
  await page.locator("#planStage").selectOption("preparing");
  await page.locator("#planSchool").selectOption(hkbu);
  await page.locator("#planNote").fill(note);
  await page.locator("#savePlanBtn").tap();
  await page.locator("#plan-" + hult).tap();
  assert.match(await page.locator("#planDeadline").innerText(), /主辦方截止.*3月1日 07:59[\s\S]*校內賽可能較早/);
  await page.locator("#planNote").fill("私人測試字串");
  await page.locator("#savePlanBtn").tap();
  await page.locator("#card-" + hult).tap();
  const ics = await downloadFrom(page, "modalIcsBtn");
  assert.match(ics.buffer.toString(), /DTSTART;VALUE=DATE:20270301/);
  assert.doesNotMatch(ics.buffer.toString(), /私人測試字串/);
  await page.keyboard.press("Escape");
  await page.locator("#planFilter").selectOption("preparing");
  assert.equal(await page.locator(".card").count(), 1);
  await page.locator("#openBackupBtn").tap();
  await focused(page, "closeBackup");
  const file = await downloadFrom(page, "downloadPlans");
  assert.equal(file.name, "radarhk-applications-" + feed.lastUpdated + ".json");
  assert.deepEqual(JSON.parse(file.buffer), await readPlans(page));
  assert.equal(JSON.parse(file.buffer).items.length, 3);
  assert.doesNotMatch(file.buffer.toString(), /https:|verifiedOn|deadline/);

  const fresh = await newPage(t, mobile);
  await savedWith(fresh, [scholarship, hult]);
  await fresh.locator("#plan-" + hult).tap();
  await fresh.locator("#planNote").fill("保留本機");
  await fresh.locator("#savePlanBtn").tap();
  const before = await readPlans(fresh);
  const preview = async () => {
    await fresh.locator("#openBackupBtn").press("Enter");
    const picker = fresh.waitForEvent("filechooser");
    await fresh.locator("#chooseBackup").press("Enter");
    await (await picker).setFiles({ ...file, mimeType: "application/json" });
    assert.equal(await fresh.locator("#restoreName").innerText(), file.name);
    await fresh.locator("#restorePreview").waitFor();
    return fresh.locator("#restorePreview").innerText();
  };
  assert.match(await preview(), /新增 1 項.*補充.* 1 項.*保留本機紀錄 1 項/);
  assert.deepEqual(await readPlans(fresh), before);
  await fresh.locator("#cancelRestore").press("Enter");
  await focused(fresh, "openBackupBtn");
  assert.deepEqual(await readPlans(fresh), before);
  await preview();
  await fresh.locator("#applyRestore").press("Enter");
  await focused(fresh, "openBackupBtn");
  const merged = await readPlans(fresh);
  assert.deepEqual(merged.items[0], { id: scholarship, stage: "preparing", school: hkbu, note });
  assert.equal(merged.items[1].note, "保留本機");
  assert.equal(merged.items[2].id, "withdrawn");
  assert.match(await preview(), /新增 0 項.*保留本機紀錄 3 項/);
  assert.equal(await fresh.locator("#applyRestore").isVisible(), false);
  await fresh.keyboard.press("Escape");
  await fresh.reload();
  await fresh.locator('[data-view="saved"]').tap();
  await fresh.locator("#plan-" + scholarship).tap();
  assert.equal(await fresh.locator("#planNote").inputValue(), note);
  assert.equal(await fresh.locator("#planSchool").inputValue(), hkbu);
  assert.deepEqual(await readPlans(fresh), merged);
});

test("planner invalid files undo the last preview, never modify the list or send a request", async t => {
  const page = await newPage(t, mobile);
  await home(page);
  await page.locator('[data-view="saved"]').tap();
  await page.locator("#openBackupBtn").tap();
  assert.ok(await page.locator("#downloadPlans").isDisabled());
  const requests = [];
  page.on("request", request => requests.push(request.url()));
  const row = { id: hult, stage: "checked", note, school: "" };
  const file = { format: "radarhk-applications", version: 1, items: [row] };
  const select = buffer => page.locator("#restoreFile").setInputFiles({
    name: "copy.json", mimeType: "application/json", buffer
  });
  await select(Buffer.from(JSON.stringify(file)));
  await page.locator("#applyRestore").waitFor();
  for (const buffer of [
    Buffer.from("{"), Buffer.from([0xc3, 0x28]), Buffer.from(JSON.stringify({ ...file, version: 2 })),
    Buffer.from(JSON.stringify({ ...file, items: [row, row] })),
    Buffer.from(JSON.stringify({ ...file, items: [row, { ...row, id: "b", url: "https://example.org" }] })),
    Buffer.alloc(2 * 1024 * 1024 + 1)
  ]) {
    await select(buffer);
    await page.getByText(/未能還原|檔案超過/).waitFor();
    assert.equal(await page.locator("#applyRestore").isVisible(), false);
    assert.equal(await readPlans(page), null);
  }
  assert.deepEqual(requests, []);
});

test("planner blocked saves preserve the original, explain temporary records and allow a download", async t => {
  const page = await newPage(t, mobile);
  await page.addInitScript(key => {
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function (name, value) {
      if (name === key) throw new DOMException("Synthetic quota", "QuotaExceededError");
      original.call(this, name, value);
    };
  }, applicationKey);
  await home(page);
  await page.locator("#card-" + hult).tap();
  await page.locator("#modalSaveBtn").tap();
  assert.match(await page.locator("#detailPlanStatus").innerText(), /下載備份/);
  await page.locator("#modalPlanBtn").tap();
  assert.match(await page.locator("#planWarning").innerText(), /只留喺今個分頁/);
  await page.locator("#planNote").fill(note);
  await page.locator("#savePlanBtn").tap();
  await page.keyboard.press("Escape");
  await page.locator('[data-view="saved"]').tap();
  assert.match(await page.locator("#planNotice").innerText(), /下載備份/);
  assert.equal(await readPlans(page), null);
  await page.locator("#openBackupBtn").tap();
  const backup = await downloadFrom(page, "downloadPlans");
  assert.equal(JSON.parse(backup.buffer).items[0].note, note);
  assert.equal(await readPlans(page), null);
});

test("planner protects newer browser data and reports a change from another tab", async t => {
  const page = await newPage(t);
  await home(page);
  const future = { format: "radarhk-applications", version: 2, items: [] };
  await page.evaluate(([key, value]) => localStorage.setItem(key, JSON.stringify(value)), [applicationKey, future]);
  await page.reload();
  await page.locator("#save-" + hult).press("Enter");
  assert.deepEqual(await readPlans(page), future);
  assert.match(await page.locator("#planNotice").innerText(), /保留原檔/);

  const context = await browser.newContext(locale);
  const older = await newPage(t, {}, context);
  await savedWith(older, [hult]);
  await older.locator("#plan-" + hult).press("Enter");
  await older.locator("#planNote").fill("較早分頁");
  const other = await newPage(t, {}, context);
  t.after(() => context.close());
  await home(other);
  await other.locator('[data-view="saved"]').press("Enter");
  await other.locator("#plan-" + hult).press("Enter");
  await other.locator("#planNote").fill("較新分頁");
  await other.locator("#savePlanBtn").press("Enter");
  await older.locator("#savePlanBtn").press("Enter");
  assert.match(await older.locator("#planNotice").innerText(), /另一個分頁/);
  assert.equal((await readPlans(older)).items[0].note, "較新分頁");
  await older.locator("#openBackupBtn").press("Enter");
  assert.equal(JSON.parse((await downloadFrom(older, "downloadPlans")).buffer).items[0].note, "較早分頁");
});

test("planner moves focus to the progress filter when all unlisted bookmarks reappear", async t => {
  const page = await newPage(t, mobile);
  await page.addInitScript(([key, id]) => localStorage.setItem(key, JSON.stringify([id])), [legacyKey, scholarship]);
  const hold = await holdNextFeed(page);
  await page.goto(origin + "/", { waitUntil: "domcontentloaded" });
  const request = await hold.request;
  await page.locator('[data-view="saved"]').press("Enter");
  await page.locator("#unlistedLabel").focus();
  await focused(page, "unlistedLabel");
  await request.fulfill({ json: feed });
  await page.locator("#plan-" + scholarship).waitFor();
  await focused(page, "planFilter");
  assert.equal(await page.locator("#unlistedPlans").isVisible(), false);
  assert.equal(await readPlans(page), null);
});

test("planner keeps a withdrawn opportunity's draft during slow refresh and restores focus", async t => {
  const page = await newPage(t, mobile);
  await page.clock.install({ time: new Date(feed.lastUpdated + "T00:00:00Z") });
  await page.goto(origin + "/");
  await page.locator("#save-" + scholarship).tap();
  const hold = await holdNextFeed(page);
  await page.reload({ waitUntil: "domcontentloaded" });
  const request = await hold.request;
  await page.locator('[data-view="saved"]').tap();
  await page.clock.fastForward(3000);
  await page.locator("#plan-" + scholarship).tap();
  assert.match(await page.locator("#planWarning").innerText(), /清單副本/);
  await page.locator("#planSchool").selectOption(hkbu);
  await page.locator("#planNote").fill(note);
  await request.fulfill({ json: {
    ...feed, opportunities: feed.opportunities.filter(item => item.id !== scholarship)
  } });
  await page.locator("#feedNotice").waitFor({ state: "hidden" });
  await focused(page, "planNote");
  assert.match(await page.locator("#planDeadline").innerText(), /暫未列出/);
  assert.doesNotMatch(await page.locator("#planDeadline").innerText(), /1月18日|2月5日/);
  assert.equal(await page.locator("#planSchool").inputValue(), hkbu);
  assert.equal(await page.locator("#planNote").inputValue(), note);
  await page.locator("#savePlanBtn").press("Enter");
  await focused(page, "unlistedLabel");
  assert.equal((await readPlans(page)).items[0].note, note);
  await page.locator("#unlistedLabel").press("Enter");
  await page.locator("#plan-" + scholarship).tap();
  assert.equal(await page.locator("#planNote").inputValue(), note);
  await page.keyboard.press("Escape");
  await page.reload();
  await page.locator('[data-view="saved"]').tap();
  await page.locator("#card-" + scholarship).waitFor();
  assert.match(await page.locator(".deadline-date").innerText(), /浸大.*1月18日/);
  assert.equal(await page.locator("#unlistedPlans").isVisible(), false);
});

test("planner separates unknown, future and past dates on a narrow screen with enlarged text", async t => {
  const page = await newPage(t, mobile);
  const unknown = "hkpc-summer-innotalent-2027";
  const future = "hk-ai-challenge-2027";
  const past = "hkie-scholarship-2026-27";
  await savedWith(page, [unknown, future, past]);
  await page.addStyleTag({ content: "html { font-size: 150% }" });
  const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth &&
    [...document.querySelectorAll(".modal-card, .card, #chooseBackup, #restoreName, #planNote, #planFilter")]
      .every(el => !el.clientWidth || el.scrollWidth <= el.clientWidth + 1));
  assert.ok(await fits());
  for (const [id, expected] of [[unknown, /日期待確認.*3 月底/],
    [future, /2月1日 開放報名[\s\S]*2月28日 23:59[\s\S]*未開放報名/], [past, /只適用於大學[\s\S]*提名已截止/]]) {
    await page.locator("#plan-" + id).tap();
    assert.match(await page.locator("#planDeadline").innerText(), expected);
    assert.equal(await page.locator("#planSchool").isVisible(), false);
    assert.ok(await fits());
    // Read CSS pixels directly. Firefox's remote quad can turn exactly 44 into 43.999998.
    for (const button of ["closePlan", "planStage", "savePlanBtn", "removePlanBtn"]) {
      const height = await page.locator("#" + button).evaluate(el => el.getBoundingClientRect().height);
      assert.ok(height >= 44, button + " height " + height);
    }
    await page.locator("#closePlan").tap();
  }
  await page.locator("#openBackupBtn").tap();
  const picker = page.waitForEvent("filechooser");
  await page.locator("#chooseBackup").tap();
  const name = "radarhk-".repeat(15) + "備份.json";
  await (await picker).setFiles({ name, mimeType: "application/json", buffer: Buffer.from("{}") });
  await page.getByText(/未能還原/).waitFor();
  assert.equal(await page.locator("#restoreName").innerText(), name);
  assert.ok(await fits());
  await page.locator("#cancelRestore").tap();
  assert.equal(await readPlans(page), null);
});

test("planner restores with no public data and does not match a replacement campus by index", async t => {
  const page = await newPage(t, mobile);
  await page.clock.setFixedTime(new Date("2026-12-27T17:00:00Z"));
  await page.route("**/opportunities.json", route => route.abort(), { times: 1 });
  await page.goto(origin + "/");
  await page.locator("#retryFeed").waitFor();
  await page.locator('[data-view="saved"]').tap();
  await page.locator("#openBackupBtn").tap();
  const record = { id: scholarship, stage: "checked", school: hkbu, note };
  const buffer = Buffer.from(JSON.stringify({ format: "radarhk-applications", version: 1, items: [record] }));
  await page.locator("#restoreFile").setInputFiles({ name: "my.json", mimeType: "application/json", buffer });
  await page.locator("#applyRestore").tap();
  await page.locator("#unlistedLabel").press("Enter");
  await page.locator("#plan-" + scholarship).tap();
  assert.match(await page.locator("#planDeadline").innerText(), /暫未列出/);
  assert.equal(await page.locator("#planNote").inputValue(), note);
  await page.keyboard.press("Escape");
  const original = feed.opportunities.find(row => row.id === scholarship);
  const revised = { ...original, campusExamples: original.campusExamples.filter(c => c.label !== hkbu) };
  await page.route("**/opportunities.json", route => route.fulfill({
    json: { ...feed, opportunities: [revised] }
  }), { times: 1 });
  await page.locator("#retryFeed").tap();
  await page.locator(".card").waitFor();
  assert.match(await page.locator(".deadline-date").innerText(), /原選院校未列出/);
  await page.locator("#plan-" + scholarship).tap();
  const text = await page.locator("#planDeadline").innerText();
  assert.match(text, /原選院校未列出[\s\S]*只適用於大學/);
  assert.doesNotMatch(text, /理大|中大|1月18日/);
  await page.locator("#savePlanBtn").tap();
  assert.deepEqual((await readPlans(page)).items, [record]);
});
