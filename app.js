const STORAGE_SAVED = "radarhk_saved_ids_v1";
const STORAGE_PREFS = "radarhk_prefs_v1";
const FEED_URL = new URL("./opportunities.json", document.baseURI);
const STORAGE_FEED = "radarhk_feed_v1:" + FEED_URL.pathname;

let allOpportunities = [];
let currentView = "explore";
let currentCategory = "全部";
let currentSort = "recommended";
let currentQuery = "";
let activeOpportunity = null;

const { hongKongClock, hasCampusDeadlines, hasPassed, hasVerification, canExport, makeICS } =
  typeof RadarDeadlines === "undefined" ? {} : RadarDeadlines;
let clock = hongKongClock?.();
const storageNotice = document.getElementById("storageNotice");

function readSetting(key, valid, fallback) {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return fallback;
    const value = JSON.parse(raw);
    if (valid(value)) return value;
  } catch {
    // Browsers can block storage or leave unreadable data from an older version.
  }
  storageNotice.textContent = "讀唔到部分收藏或配對設定，你仍然可以瀏覽機會同下載日曆。";
  storageNotice.classList.remove("hidden");
  return fallback;
}

function saveSetting(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    storageNotice.textContent = "未能儲存今次更改。重新整理或關閉分頁後，更改可能會消失。";
    storageNotice.classList.remove("hidden");
  }
}

const isStringList = value => Array.isArray(value) && value.every(item => typeof item === "string");
const planStore = typeof RadarPlanner === "undefined" ? null :
  RadarPlanner.open(() => localStorage, "radarhk_applications_v1:" + FEED_URL.pathname, STORAGE_SAVED);
let applications = planStore?.entries || new Map();
let planFilter = "";
let planProblem = planStore?.problem || "";
let prefs = readSetting(STORAGE_PREFS, value => typeof value?.year === "string" && isStringList(value.tags),
  { year: "", tags: [] });

const cardsGrid = document.getElementById("cardsGrid");
const calendarView = document.getElementById("calendarView");
const calendarHeading = document.getElementById("calendarHeading");
const feedNotice = document.getElementById("feedNotice");
const feedStatus = document.getElementById("feedStatus");
const retryFeed = document.getElementById("retryFeed");
let feedReady = false;
let backupDate = null;
const toolbarSection = document.getElementById("toolbarSection");
const heroSection = document.getElementById("heroSection");
const resultCount = document.getElementById("resultCount");
const savedCountEl = document.getElementById("savedCount");
const lastUpdatedEl = document.getElementById("lastUpdated");
const searchInput = document.getElementById("searchInput");
const sortSelect = document.getElementById("sortSelect");
const prefBanner = document.getElementById("prefBanner");

function toggleSaved(id, dirtyDraft = false) {
  const next = new Map(applications);
  if (next.has(id)) {
    if ((dirtyDraft || !RadarPlanner.untouched(next.get(id))) &&
        !window.confirm("移除收藏會一併刪除呢項嘅進度、院校選擇同備註，包括未儲存嘅更改。確定移除？")) return false;
    next.delete(id);
  } else next.set(id, RadarPlanner.blank(id));
  return commitPlans(next);
}

function daysUntil(dateStr) {
  return RadarDeadlines.daysUntil(dateStr, clock.day);
}

function formatDateHK(dateStr) {
  const [y, m, d] = dateStr.split("-").map(Number);
  return `${y}年${m}月${d}日`;
}

function getDaysBadge(days) {
  if (days < 0) return { text: "已截止", cls: "expired" };
  if (days === 0) return { text: "今日截止", cls: "urgent" };
  if (days <= 14) return { text: `仲有 ${days} 日`, cls: "urgent" };
  return { text: `仲有 ${days} 日`, cls: "" };
}

// The date for a nomination is the university's deadline. Students apply earlier.
function isNomination(item) {
  return item.deadlineType === "nomination";
}

function refreshClock() {
  const next = hongKongClock();
  if (next.day === clock.day && next.time === clock.time) return;
  const crossed = record => hasPassed(record, next) !== hasPassed(record, clock);
  const changed = next.day !== clock.day ||
    allOpportunities.some(item => crossed(item) || item.campusExamples?.some(crossed));
  clock = next;
  if (!changed || !allOpportunities.length) return;
  refreshList();
  if (activeOpportunity && detailModal.open) {
    renderDeadline(activeOpportunity);
    document.querySelector("#modalVerification .check-date").textContent = verificationText(activeOpportunity);
  }
}

function statusOf(item) {
  return RadarDeadlines.status(item, clock);
}

// Keep undated, campus and archived groups separate, even when sorting descending.
const groupOrder = { dated: 0, notYet: 0, campus: 1, unknown: 2, listedPast: 3, closed: 4 };

function compareDeadlines(a, b, direction = 1) {
  const group = groupOrder[statusOf(a)] - groupOrder[statusOf(b)];
  if (group) return group;
  if (a.deadlineType || b.deadlineType) {
    return Number(hasCampusDeadlines(a)) - Number(hasCampusDeadlines(b));
  }
  const date = a.deadline.localeCompare(b.deadline);
  if (date) return direction * date;
  // Only compare published times. An omitted time is neither midnight nor the end of the day.
  if (!a.deadlineTime || !b.deadlineTime) return Number(!a.deadlineTime) - Number(!b.deadlineTime);
  return direction * a.deadlineTime.localeCompare(b.deadlineTime);
}

function deadlineBadge(item) {
  switch (statusOf(item)) {
    case "unknown": return { text: "日期待確認", cls: "uncertain" };
    case "listedPast": return { text: "所列校期已過", cls: "expired" };
    case "campus": return { text: "按院校截止", cls: "" };
    case "closed": return { text: isNomination(item) ? "提名已截止" : "已截止", cls: "expired" };
    case "notYet": return { text: "未開放報名", cls: "" };
    default: return getDaysBadge(daysUntil(item.deadline));
  }
}

function nominationLabel(item) {
  return `大學向主辦方提交提名：${formatDateHK(item.deadline)} 截止（只適用於大學）。`;
}

function scoreOpportunity(item) {
  const state = statusOf(item);
  if (state === "closed" || state === "listedPast") return -2;
  // An interest match cannot turn an unverified or unsuitable record into a recommendation.
  if (item.recommend === false || state === "unknown" || !hasVerification(item, clock)) return -1;
  let score = state === "dated" && daysUntil(item.deadline) <= 30 ? 20 : 0;
  if (prefs.year && item.years?.length) {
    if (!item.years.includes(prefs.year)) return -1;
    score += 30;
  }
  if (prefs.tags && prefs.tags.length > 0 && item.tags) {
    for (const t of prefs.tags) {
      if (item.tags.includes(t)) score += 15;
    }
  }
  return score;
}

function normalizeSearch(text) {
  return text.normalize("NFKC").toLowerCase().replace(/匯豐|汇丰/g, "滙豐");
}

// A school name and a grade must match the same notice, never two different campuses.
function searchResult(item) {
  if (!currentQuery.trim() || currentView === "calendar") return { match: true };
  const terms = normalizeSearch(currentQuery.trim()).split(/\s+/);
  const common = normalizeSearch([
    item.title, item.organizer, item.summary, item.category, item.benefit, item.eligibility,
    ...(item.tags || [])
  ].join(" "));
  const rest = terms.filter(term => !common.includes(term));
  if (!rest.length) return { match: true };
  const matches = (item.campusExamples || []).filter(campus => {
    const text = normalizeSearch([campus.label, campus.detail].join(" "));
    return rest.every(term => text.includes(term));
  });
  return { match: matches.length > 0, campus: matches.length === 1 ? matches[0] : null };
}

function getFilteredOpportunities() {
  let list = [...allOpportunities];
  if (currentView === "saved") {
    list = list.filter(item => applications.has(item.id) && matchesProgress(applications.get(item.id)));
  }
  if (currentCategory !== "全部") {
    list = list.filter((item) => item.category === currentCategory);
  }
  if (currentQuery.trim()) list = list.filter(item => searchResult(item).match);

  if (currentSort === "recommended") {
    list.sort((a, b) => scoreOpportunity(b) - scoreOpportunity(a) || compareDeadlines(a, b));
  } else {
    const direction = currentSort === "latest" ? -1 : 1;
    list.sort((a, b) => compareDeadlines(a, b, direction));
  }
  return list;
}

function renderPrefBanner() {
  if (!prefs.year && (!prefs.tags || prefs.tags.length === 0)) {
    prefBanner.classList.add("hidden");
    prefBanner.replaceChildren();
    return;
  }
  const parts = [];
  if (prefs.year) parts.push(`年級：${prefs.year}`);
  if (prefs.tags.length) parts.push(`方向：${prefs.tags.join("、")}`);
  prefBanner.innerHTML = `
    <span></span>
    <button class="btn-outline" type="button" id="editPrefsInline">修改</button>
  `;
  prefBanner.querySelector("span").textContent = `🎯 已啟用個人化推薦（${parts.join(" · ")}）`;
  prefBanner.classList.remove("hidden");
  document.getElementById("editPrefsInline").addEventListener("click", openPrefsModal);
}

// Text from the feed remains text even when inserted into the card templates.
function escapeHTML(value) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

function verificationText(record) {
  if (!record.url) return "官方來源待補";
  if (!hasVerification(record, clock)) return "未有核對日期";
  const age = -daysUntil(record.verifiedOn);
  return "公告核對 " + record.verifiedOn + (age ? "（" + age + " 日前）" : "");
}

function dateAndTime(record) {
  const day = formatDateHK(record.deadline);
  return day + (record.deadlineTime ? " " + record.deadlineTime : " · 未列時刻");
}

function campusDate(campus) {
  if (!campus.deadline) return "確實日期待確認";
  const past = hasPassed(campus, clock);
  if (campus.contactBy) {
    const limit = past ? "最遲聯絡日已過" : "最遲聯絡日";
    return limit + " " + dateAndTime(campus) + "。如院系另訂較早日期，以較早者為準。";
  }
  const prefix = past ? "已截止" : campus.deadline === clock.day ? "今日截止" : "截止";
  return prefix + " " + dateAndTime(campus);
}

function sourceLink(source) {
  return `<a href="${escapeHTML(source.url)}" target="_blank" rel="noopener noreferrer">${escapeHTML(source.label)} ↗</a>`;
}

function campusLinks(item) {
  if (!item.campusExamples?.length) return "";
  return `<ul class="campus-links">${item.campusExamples.map(campus => `
    <li>
      ${sourceLink(campus)}
      ${campus.deadline === undefined ? "" : `
        <strong class="campus-date${hasPassed(campus, clock) ? " past" : ""}">${campusDate(campus)}</strong>
        <p>${escapeHTML(campus.detail)}</p>`}
      <small class="check-date">${verificationText(campus)}</small>
    </li>`).join("")}</ul>`;
}

function cardDeadline(item, campus) {
  if (item.deadlineType === "unknown") return escapeHTML(item.deadlineNote);
  if (hasCampusDeadlines(item)) {
    const school = currentView === "saved" && applications.get(item.id)?.school;
    if (campus) {
      const prefix = school && school !== campus.label ? "搜尋結果 · " : "";
      return prefix + escapeHTML(campus.label) + " · " + campusDate(campus);
    }
    if (school) return "原選院校未列出，請再核對";
    if (statusOf(item) === "listedPast") return "其他院校請另查";
    if (!item.campusExamples.length) return isNomination(item) ? "只接受大學提名" : "請向所屬院校查詢";
    return `查看 ${item.campusExamples.length} 間院校公告`;
  }
  if (statusOf(item) === "notYet") return formatDateHK(item.opensOn) + " 開放";
  return dateAndTime(item);
}

function calendarHeadingFor(item) {
  const state = statusOf(item);
  if (state === "unknown") return "確實日期待確認";
  if (state === "listedPast") return "所列校期已過 · 其他院校請另查";
  if (state === "campus") return "校內申請期限因校而異";
  if (isNomination(item)) return "提名已截止";
  const [year, month] = item.deadline.split("-");
  return (state === "closed" ? "已截止 · " : "") + year + " 年 " + Number(month) + " 月";
}

function renderCards() {
  const list = getFilteredOpportunities();
  const missing = currentView === "saved" ? document.getElementById("unlistedList").childElementCount : 0;
  resultCount.textContent = `${list.length} 個機會` + (missing ? ` · ${missing} 項收藏未列出` : "");

  if (list.length === 0) {
    const filtered = currentQuery.trim() || currentCategory !== "全部" || (currentView === "saved" && planFilter);
    let message = "搵唔到符合條件嘅機會。";
    if (currentView === "saved" && !filtered) {
      message = missing ? `今次清單未列出你收藏嘅 ${missing} 個機會，收藏仍然保留。`
        : "你暫時未收藏任何機會，去「探索機會」撳書籤記低心水項目啦！";
    }
    cardsGrid.innerHTML = `<div class="empty-state">
      <p>${message}</p>
      ${filtered ? '<button type="button" id="resetFilters" class="btn-outline">清除全部篩選</button>' : ""}
    </div>`;
    return;
  }

  cardsGrid.innerHTML = list
    .map((item) => {
      const badge = deadlineBadge(item);
      const campus = hasCampusDeadlines(item) && (searchResult(item).campus || chosenSchool(item));
      const isSaved = applications.has(item.id);
      const action = isSaved ? "取消收藏" : "收藏";
      return `
        <article class="card" data-id="${item.id}">
          <div class="card-top">
            <div>
              <span class="cat-badge cat-${item.category}">${item.category}</span>
              <p class="card-org">${escapeHTML(item.organizer)}</p>
            </div>
            <button class="save-icon-btn ${isSaved ? "saved" : ""}" data-save-id="${item.id}" id="save-${item.id}"
              title="${action}" aria-label="收藏" aria-pressed="${isSaved}" aria-describedby="card-${item.id}">
              ${isSaved ? "🔖" : "☆"}
            </button>
          </div>
          <h2 class="card-title">
            <button type="button" id="card-${item.id}" class="card-open" aria-haspopup="dialog">${escapeHTML(item.title)}</button>
          </h2>
          <p class="card-summary">${escapeHTML(item.summary)}</p>
          <div class="tag-row">
            ${(item.tags || []).map((t) => `<span class="tag">${escapeHTML(t)}</span>`).join("")}
          </div>
          <div class="card-footer">
            <span class="deadline-date">${cardDeadline(item, campus)}</span>
            <span class="days-pill ${badge.cls}">${badge.text}</span>
          </div>
          <small class="check-date">${verificationText(campus || item)}</small>
          ${currentView === "saved" ? planAction(item.id) : ""}
        </article>
      `;
    })
    .join("");
}

function renderCalendar() {
  const expanded = new Set([...calendarView.querySelectorAll("details[open]")].map(el => el.dataset.campusId));
  const sorted = [...allOpportunities].sort(compareDeadlines);
  const groups = new Map();
  for (const item of sorted) {
    const key = calendarHeadingFor(item);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }

  calendarView.innerHTML = [...groups.entries()]
    .map(([month, items]) => `
      <div class="calendar-group">
        <h2 class="calendar-month">📅 ${month}</h2>
        <div class="calendar-list">
          ${items
            .map((item) => {
              const campus = hasCampusDeadlines(item);
              const dateLabel = campus ? "各校" : !item.deadline ? "待定" : Number(item.deadline.split("-")[2]) + " 日";
              const badge = deadlineBadge(item);
              return `
                <div class="calendar-item">
                  <div class="calendar-item-left">
                    <div class="cal-date-box">${dateLabel}</div>
                    <div>
                      <span class="cat-badge cat-${item.category}">${item.category}</span>
                      <strong id="calendar-title-${item.id}">${escapeHTML(item.title)}</strong>
                      <div class="muted">${escapeHTML(item.organizer)}${item.deadlineNote ? " · " + escapeHTML(item.deadlineNote) : ""}</div>
                      ${!campus && item.deadline ? `<div class="deadline-time">${item.deadlineTime ? item.deadlineTime + " 截止（香港）" : "未列截止時刻"}${item.opensOn ? " · " + formatDateHK(item.opensOn) + " 開放" : ""}</div>` : ""}
                      <small class="check-date">${verificationText(item)}</small>
                      ${item.campusExamples?.length ? `<details data-campus-id="${item.id}"${expanded.has(item.id) ? " open" : ""}>
                        <summary>查看 ${item.campusExamples.length} 間院校公告</summary>${campusLinks(item)}
                      </details>` : ""}
                      ${isNomination(item) ? `<div class="muted">${nominationLabel(item)}</div>` : ""}
                    </div>
                  </div>
                  <div class="calendar-actions">
                    <span class="days-pill ${badge.cls}">${badge.text}</span>
                    ${!canExport(item, clock) ? "" : `<button class="btn-secondary" data-ics-id="${item.id}" aria-describedby="calendar-title-${item.id}" type="button">加入日曆</button>`}
                    <button class="btn-outline" id="open-${item.id}" data-open-id="${item.id}" aria-describedby="calendar-title-${item.id}" aria-haspopup="dialog" type="button">詳情</button>
                  </div>
                </div>
              `;
            })
            .join("")}
        </div>
      </div>
    `)
    .join("");
}

// Background updates replace controls without a click handler to restore keyboard focus.
function refreshList() {
  const focused = document.activeElement;
  const restore = [cardsGrid, calendarView, prefBanner, unlistedPlans].some(view => view.contains(focused))
    ? restoreAfterRender(focused) : null;
  render();
  if (planModal.open) renderPlanContext(planSchool.value);
  // The summary stays in the DOM when the feed resolves all unlisted bookmarks.
  if (focused?.id === "unlistedLabel" && unlistedPlans.classList.contains("hidden")) stageFilter.focus();
  else if (restore && !focused.isConnected) restore();
}

function render() {
  savedCountEl.textContent = applications.size;
  if (planStore) renderPlanTools();
  renderPrefBanner();
  const isCalendar = currentView === "calendar";
  heroSection.classList.toggle("hidden", isCalendar);
  toolbarSection.classList.toggle("hidden", isCalendar);
  cardsGrid.classList.toggle("hidden", isCalendar || !feedReady);
  calendarHeading.classList.toggle("hidden", !isCalendar);
  calendarView.classList.toggle("hidden", !isCalendar || !feedReady);
  for (const tab of document.querySelectorAll(".nav-tab")) {
    const active = tab.dataset.view === currentView;
    tab.classList.toggle("active", active);
    if (active) tab.setAttribute("aria-current", "page");
    else tab.removeAttribute("aria-current");
  }
  for (const pill of document.querySelectorAll(".pill")) {
    const active = pill.dataset.category === currentCategory;
    pill.classList.toggle("active", active);
    pill.setAttribute("aria-pressed", active);
  }
  if (!feedReady) {
    resultCount.textContent = "";
    cardsGrid.replaceChildren();
    calendarView.replaceChildren();
  } else if (isCalendar) renderCalendar();
  else renderCards();
}

function downloadICS(item) {
  refreshClock();
  if (!allOpportunities.includes(item) || !canExport(item, clock)) return;
  const ics = makeICS(backupDate
    ? { ...item, deadlineNote: [item.deadlineNote, backupWarning()].filter(Boolean).join("\n") }
    : item);
  if (!ics) return;

  downloadFile(ics, "text/calendar", item.id + ".ics");
}

function downloadFile(content, type, filename) {
  const blob = new Blob([content], { type: type + ";charset=utf-8" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

// A save or preference change can replace the trigger while a dialog is open.
// When a saved item disappears, move to its neighbour or back to search.
function restoreAfterRender(trigger) {
  const card = trigger.closest(".card");
  const campus = trigger.closest("details")?.dataset.campusId;
  const reminder = trigger.dataset.icsId;
  const index = card ? [...cardsGrid.children].indexOf(card) : -1;
  const selector = trigger.matches("[data-save-id]") ? "[data-save-id]" :
    trigger.matches("[data-plan-id]") ? "[data-plan-id]" : ".card-open";
  return () => {
    let target = trigger.id && document.getElementById(trigger.id);
    if (trigger.id === "modalPlanBtn") {
      if (!detailModal.open) target = feedStatus;
      else if (trigger.classList.contains("hidden")) target = document.getElementById("modalSaveBtn");
    }
    if (campus) {
      const details = calendarView.querySelector(`[data-campus-id="${campus}"]`);
      const link = details && [...details.querySelectorAll("a")].find(a => a.href === trigger.href);
      target = link || details?.querySelector("summary") || document.getElementById("open-" + campus);
    }
    if (reminder) {
      target = calendarView.querySelector(`[data-ics-id="${reminder}"]`) || document.getElementById("open-" + reminder);
    }
    if (!target && index >= 0) {
      const cards = cardsGrid.querySelectorAll(".card");
      target = cards[Math.min(index, cards.length - 1)]?.querySelector(selector) ||
        (trigger.dataset.planId && planFilter ? stageFilter : searchInput);
    }
    if (!target && currentView === "calendar") target = calendarView.querySelector("[data-open-id]");
    if (trigger.dataset.planId && (!target || target.closest(".hidden"))) target = stageFilter;
    if (target?.closest("#unlistedPlans:not([open])")) target = document.getElementById("unlistedLabel");
    if (!target && !feedReady && !retryFeed.classList.contains("hidden")) target = retryFeed;
    (target || document.getElementById("openPrefsBtn")).focus();
  };
}

function showDialog(dialog, trigger) {
  const restore = restoreAfterRender(trigger);
  const previousFocus = document.activeElement;
  // "close" is queued. Don't steal focus from the user's next action or a reopened dialog.
  dialog.onclose = () => {
    if (dialog.open) return;
    dialog.onclose = null;
    const focused = document.activeElement;
    const needsFocus = focused === previousFocus || focused === document.body || dialog.contains(focused);
    if (dialog === detailModal && !activeOpportunity) {
      if (needsFocus) feedStatus.focus(); // The item is missing from the new list.
      return;
    }
    if (dialog === detailModal) activeOpportunity = null;
    if (needsFocus) restore();
  };
  dialog.showModal();
  dialog.querySelector(".modal-card").scrollTop = 0;
}

// Detail modal
const detailModal = document.getElementById("detailModal");
function renderModalBadges(item) {
  const badge = deadlineBadge(item);
  document.getElementById("modalBadges").innerHTML = `
    <span class="cat-badge cat-${item.category}">${item.category}</span>
    <span class="days-pill ${badge.cls}">${badge.text}</span>
  `;
}

function showSelectedCampus() {
  const picker = document.getElementById("campusSelect");
  if (!picker) return;
  document.querySelectorAll("#modalDeadline .campus-links li").forEach((notice, index) => {
    notice.hidden = picker.value !== "" && Number(picker.value) !== index;
  });
}

function renderDeadline(item, initial = false) {
  renderModalBadges(item);
  const deadlineEl = document.getElementById("modalDeadline");
  const picker = document.getElementById("campusSelect");
  // A refreshed list may put another school at the old numeric index.
  const previousSchool = picker?.value ? picker.selectedOptions[0].label : null;
  const selected = initial ? searchResult(item).campus || chosenSchool(item)
    : item.campusExamples?.find(c => c.label === previousSchool);
  const selectedIndex = item.campusExamples?.indexOf(selected);
  const focusedPicker = picker && document.activeElement === picker;
  const focusedSource = deadlineEl.contains(document.activeElement) ? document.activeElement.href : null;
  const icsButton = document.getElementById("modalIcsBtn");
  const showIcs = canExport(item, clock);
  if (!showIcs && document.activeElement === icsButton) document.getElementById("modalSaveBtn").focus();
  icsButton.classList.toggle("hidden", !showIcs);
  deadlineEl.replaceChildren();
  deadlineEl.classList.toggle("date-lines", !hasCampusDeadlines(item));
  if (hasCampusDeadlines(item)) {
    deadlineEl.textContent = item.deadlineNote;
    if (item.campusExamples.length > 1) {
      const label = document.createElement("label");
      label.className = "campus-picker";
      label.textContent = "選擇院校公告";
      const select = document.createElement("select");
      select.id = "campusSelect";
      select.add(new Option("全部院校公告", ""));
      item.campusExamples.forEach((c, i) => select.add(new Option(c.label, String(i))));
      select.value = selectedIndex >= 0 ? String(selectedIndex) : "";
      select.addEventListener("change", showSelectedCampus);
      label.appendChild(select);
      deadlineEl.appendChild(label);
      if (focusedPicker) select.focus();
    }
    deadlineEl.insertAdjacentHTML("beforeend", campusLinks(item));
    showSelectedCampus();
    if (isNomination(item)) {
      const nomination = document.createElement("p");
      nomination.className = "nomination-note";
      nomination.textContent = nominationLabel(item);
      deadlineEl.appendChild(nomination);
    }
  } else {
    const lines = [];
    if (item.opensOn) lines.push(formatDateHK(item.opensOn) + " 開放報名");
    lines.push(item.deadline ? "截止 " + dateAndTime(item) : "未有確實截止日期");
    if (item.deadlineNote) lines.push(item.deadlineNote);
    deadlineEl.textContent = lines.join("\n");
  }
  if (focusedSource || (focusedPicker && !document.getElementById("campusSelect"))) {
    const link = [...deadlineEl.querySelectorAll("li:not([hidden]) a")].find(a => a.href === focusedSource);
    (link || document.getElementById("campusSelect") || document.getElementById("closeDetailModal")).focus();
  }
}

function renderDetail(item, initial = false) {
  activeOpportunity = item;
  document.getElementById("modalTitle").textContent = item.title;
  document.getElementById("modalOrg").textContent = item.organizer;
  document.getElementById("modalSummary").textContent = item.summary;
  document.getElementById("modalEligibility").textContent = item.eligibility || "未列申請資格，請先向主辦方確認。";
  document.getElementById("modalBenefit").textContent = item.benefit || "未列明，請向主辦方查詢。";
  renderDeadline(item, initial);
  const source = document.getElementById("modalSourceLink");
  const verification = document.getElementById("modalVerification");
  const alternateFocused = verification.contains(document.activeElement);
  if (!item.url && document.activeElement === source) document.getElementById("closeDetailModal").focus();
  source.classList.toggle("hidden", !item.url);
  if (item.url) source.href = item.url;
  else source.removeAttribute("href");
  verification.textContent = item.url ? new URL(item.url).hostname : "";
  const checked = document.createElement("small");
  checked.className = "check-date";
  checked.textContent = verificationText(item);
  verification.appendChild(checked);
  if (item.sourceNote) {
    const note = document.createElement("p");
    note.textContent = item.sourceNote;
    verification.appendChild(note);
  }
  if (item.extraSource) verification.insertAdjacentHTML("beforeend", sourceLink(item.extraSource));
  if (alternateFocused) (verification.querySelector("a") || document.getElementById("closeDetailModal")).focus();
  updateModalSave();
}

function openDetailModal(item) {
  renderDetail(item, true);
  document.getElementById("modalUpdate").textContent = backupWarning();
  const prefix = currentView === "calendar" ? "open-" : "card-";
  showDialog(detailModal, document.getElementById(prefix + item.id));
}

function updateModalSave() {
  document.getElementById("detailPlanStatus").textContent = planWarning();
  const saved = applications.has(activeOpportunity.id);
  const button = document.getElementById("modalSaveBtn");
  button.textContent = saved ? "已收藏 🔖" : "收藏";
  button.setAttribute("aria-pressed", saved);
  const planButton = document.getElementById("modalPlanBtn");
  planButton.classList.toggle("hidden", !saved);
  if (saved) planButton.textContent = RadarPlanner.stages[applications.get(activeOpportunity.id).stage] + " · 記低進度";
}

// The plan editor owns a draft only. It never modifies the public opportunities.
const planModal = document.getElementById("planModal");
const planStage = document.getElementById("planStage");
const planSchool = document.getElementById("planSchool");
const planNote = document.getElementById("planNote");
const planNotice = document.getElementById("planNotice");
const unlistedPlans = document.getElementById("unlistedPlans");
const stageFilter = document.getElementById("planFilter");
let editingId = null;
let initialSchool = "";

function planWarning() {
  if (!planProblem) return "";
  const reason = {
    unreadable: "未能讀取原有申請清單，已保留原檔。",
    changed: "另一個分頁已經更改清單，為免覆蓋而暫停寫入。",
    temporary: "瀏覽器未能儲存申請清單。"
  };
  return reason[planProblem] + "更改只留喺今個分頁，離開前請喺「我的收藏」下載備份。";
}

function commitPlans(next, message = "") {
  try {
    planProblem = planStore.write(next);
  } catch {
    window.alert("未能儲存。請檢查記錄格式或清單係咪已達 500 項。");
    return false;
  }
  applications = next;
  planNotice.textContent = planWarning() || message;
  return true;
}

function matchesProgress(record) {
  return !planFilter || planFilter === record.stage;
}

function chosenSchool(item) {
  if (currentView !== "saved") return;
  const school = applications.get(item.id)?.school;
  return item.campusExamples?.find(campus => campus.label === school);
}

function stageText(record) {
  return RadarPlanner.stages[record.stage] + (record.note ? " · 有備註" : "");
}

function planAction(id) {
  return '<button class="btn-secondary plan-action" type="button" id="plan-' + id +
    '" data-plan-id="' + id + '" aria-haspopup="dialog" aria-describedby="card-' + id + '">' +
    '<span>' + stageText(applications.get(id)) + '</span><span>編輯進度</span></button>';
}

function renderPlanTools() {
  const saved = currentView === "saved";
  heroSection.classList.toggle("saved-hero", saved);
  document.getElementById("exploreIntro").classList.toggle("hidden", saved);
  document.getElementById("savedIntro").classList.toggle("hidden", !saved);
  document.getElementById("planTools").classList.toggle("hidden", !saved);
  if (!saved && !planProblem) planNotice.textContent = "";
  planNotice.classList.toggle("hidden", !planNotice.textContent);
  const list = document.getElementById("unlistedList");
  list.replaceChildren();
  if (!saved) {
    unlistedPlans.classList.add("hidden");
    return;
  }
  const records = [...applications.values()];
  for (const option of stageFilter.options) {
    const count = option.value ? records.filter(row => row.stage === option.value).length : records.length;
    option.textContent = (RadarPlanner.stages[option.value] || "全部進度") + "（" + count + "）";
  }
  stageFilter.value = planFilter;
  const listed = new Set(allOpportunities.map(item => item.id));
  const missing = records.filter(row => !listed.has(row.id) && matchesProgress(row));
  unlistedPlans.classList.toggle("hidden", !missing.length);
  if (!missing.length) return;
  document.getElementById("unlistedLabel").textContent = "暫未列出嘅紀錄（" + missing.length + "）";
  for (const record of missing) {
    const button = document.createElement("button");
    button.className = "btn-secondary";
    button.type = "button";
    button.id = "plan-" + record.id;
    button.dataset.planId = record.id;
    button.setAttribute("aria-haspopup", "dialog");
    button.textContent = record.id + " · " + stageText(record) + " · 編輯進度";
    list.appendChild(button);
  }
}

function planDeadlineText(item, school) {
  if (!item) return "暫未列出，請另查主辦方或院校公告。";
  if (item.deadlineType === "unknown") return "日期待確認 · " + item.deadlineNote + "\n" + verificationText(item);
  if (hasCampusDeadlines(item)) {
    const campus = item.campusExamples.find(c => c.label === school);
    let text = school ? "原選院校未列出，請再核對校內期限。" : "學生申請期限按院校而定，請查校內公告。";
    if (campus) text = "校內（香港時間）· " + campus.label + " " + campusDate(campus) + "\n" + verificationText(campus);
    else if (statusOf(item) === "listedPast") text += "\n所列校期已過，其他院校請另查。";
    if (isNomination(item)) text += "\n" + nominationLabel(item);
    if (statusOf(item) === "closed") text += "\n提名已截止。";
    return text;
  }
  const opening = statusOf(item) === "notYet" ? formatDateHK(item.opensOn) + " 開放報名\n" : "";
  return opening + "主辦方截止（香港時間）" + dateAndTime(item) + "\n" +
    deadlineBadge(item).text + " · " + verificationText(item) + (item.deadlineNote ? "\n" + item.deadlineNote : "");
}

function renderPlanContext(school) {
  const item = allOpportunities.find(row => row.id === editingId);
  document.getElementById("planTitle").textContent = item?.title || "項目編號 " + editingId;
  document.getElementById("planWarning").textContent = backupWarning() + planWarning();
  const labels = (item?.campusExamples || []).map(c => c.label);
  planSchool.replaceChildren(new Option("未選院校", ""));
  for (const label of labels) planSchool.add(new Option(label, label));
  if (school && !labels.includes(school)) planSchool.add(new Option("原選院校未列出", school));
  planSchool.value = school;
  document.getElementById("planSchoolField").classList.toggle("hidden", !labels.length && !school);
  document.getElementById("planDeadline").textContent = planDeadlineText(item, school);
}

function noteLength() {
  document.getElementById("noteLength").textContent = planNote.value.length + " / " + planNote.maxLength;
}

function openPlan(id, trigger) {
  const record = applications.get(id);
  if (!record) return;
  editingId = id;
  planStage.value = record.stage;
  planNote.value = record.note;
  noteLength();
  // Offer the school the student is viewing, but never replace a saved choice implicitly.
  const picker = trigger.id === "modalPlanBtn" && document.getElementById("campusSelect");
  initialSchool = record.school || (picker?.value ? picker.selectedOptions[0].label : "");
  renderPlanContext(initialSchool);
  showDialog(planModal, trigger);
}

function endPlan() {
  planModal.close();
  editingId = null;
  initialSchool = "";
  planNote.value = "";
}

function planChanged() {
  const old = applications.get(editingId);
  return old && (old.stage !== planStage.value || initialSchool !== planSchool.value || old.note !== planNote.value);
}

function discardPlan() {
  if (!planChanged() || window.confirm("進度或備註未儲存。確定放棄今次更改？")) endPlan();
}

function finishPlan(remove) {
  if (!applications.has(editingId)) return;
  if (remove) {
    if (!toggleSaved(editingId, planChanged())) return;
  } else {
    const next = new Map(applications);
    next.set(editingId, { id: editingId, stage: planStage.value, school: planSchool.value, note: planNote.value });
    if (!commitPlans(next, "已儲存個人紀錄，未有向主辦方提交任何資料。")) return;
  }
  render();
  if (detailModal.open && activeOpportunity) {
    updateModalSave();
    const picker = document.getElementById("campusSelect");
    if (picker && !remove) {
      const index = activeOpportunity.campusExamples.findIndex(c => c.label === planSchool.value);
      picker.value = index < 0 ? "" : String(index);
      showSelectedCampus();
    }
  }
  endPlan();
}

// Reading a backup is a preview. Only the explicit merge button can update a list.
const backupModal = document.getElementById("backupModal");
const restoreFile = document.getElementById("restoreFile");
const restoreName = document.getElementById("restoreName");
const restorePreview = document.getElementById("restorePreview");
const applyRestore = document.getElementById("applyRestore");
let pendingRestore = null;
let previewNumber = 0;

function resetPreview() {
  previewNumber++;
  pendingRestore = null;
  restoreName.textContent = "";
  restorePreview.textContent = "";
  applyRestore.classList.add("hidden");
}

async function previewRestore() {
  resetPreview();
  const request = previewNumber;
  const file = restoreFile.files[0];
  if (!file) return;
  restoreName.textContent = file.name;
  if (file.size > RadarPlanner.maxBytes) {
    restorePreview.textContent = "檔案超過 2 MB，未有改動清單。";
    return;
  }
  try {
    const bytes = await file.arrayBuffer();
    if (request !== previewNumber || !backupModal.open) return;
    const incoming = RadarPlanner.decode(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    const result = RadarPlanner.merge(applications, incoming);
    restorePreview.textContent = "新增 " + result.added + " 項，補充未編輯收藏 " + result.filled +
      " 項，同一編號保留本機紀錄 " + result.kept + " 項。" + planWarning();
    if (!result.added && !result.filled) return;
    pendingRestore = result.entries;
    applyRestore.classList.remove("hidden");
  } catch {
    if (request !== previewNumber) return;
    restorePreview.textContent = "未能還原。請核對 Radar HK 備份格式、版本及 500 項上限。清單未有改動。";
  }
}

function initPlanner() {
  planNotice.textContent = planWarning();
  stageFilter.add(new Option("全部進度", ""));
  for (const [stage, name] of Object.entries(RadarPlanner.stages)) {
    planStage.add(new Option(name, stage));
    stageFilter.add(new Option(name, stage));
  }
  stageFilter.addEventListener("change", () => {
    planFilter = stageFilter.value;
    render();
  });
  document.getElementById("modalPlanBtn").addEventListener("click", event => {
    if (activeOpportunity) openPlan(activeOpportunity.id, event.currentTarget);
  });
  unlistedPlans.addEventListener("click", event => {
    const trigger = event.target.closest("[data-plan-id]");
    if (trigger) openPlan(trigger.dataset.planId, trigger);
  });
  planSchool.addEventListener("change", () => renderPlanContext(planSchool.value));
  planNote.addEventListener("input", noteLength);
  document.getElementById("savePlanBtn").addEventListener("click", () => finishPlan(false));
  document.getElementById("removePlanBtn").addEventListener("click", () => finishPlan(true));
  document.getElementById("closePlan").addEventListener("click", discardPlan);
  planModal.addEventListener("cancel", event => {
    event.preventDefault();
    discardPlan();
  });
  planModal.addEventListener("click", event => { if (event.target === planModal) discardPlan(); });

  const download = document.getElementById("downloadPlans");
  document.getElementById("openBackupBtn").addEventListener("click", event => {
    resetPreview();
    restoreFile.value = "";
    download.disabled = !applications.size;
    download.textContent = "下載清單備份（" + applications.size + " 項）";
    showDialog(backupModal, event.currentTarget);
  });
  download.addEventListener("click", () => {
    downloadFile(RadarPlanner.encode(applications), "application/json",
      "radarhk-applications-" + RadarDeadlines.hongKongDay() + ".json");
  });
  document.getElementById("chooseBackup").addEventListener("click", () => restoreFile.click());
  restoreFile.addEventListener("change", previewRestore);
  applyRestore.addEventListener("click", () => {
    if (!pendingRestore || !commitPlans(pendingRestore, "已合併備份，原有進度及備註已保留。")) return;
    planFilter = "";
    render();
    backupModal.close();
  });
  document.getElementById("cancelRestore").addEventListener("click", () => backupModal.close());
  backupModal.addEventListener("close", () => {
    if (backupModal.open) return;
    resetPreview();
    restoreFile.value = "";
  });
}

// Prefs modal
const prefsModal = document.getElementById("prefsModal");
let draftPrefs = { year: "", tags: [] };

function syncPrefsUI() {
  document.querySelectorAll("#yearOptions .chip").forEach((btn) => {
    const selected = btn.dataset.year === draftPrefs.year;
    btn.classList.toggle("selected", selected);
    btn.setAttribute("aria-pressed", selected);
  });
  document.querySelectorAll("#tagOptions .chip").forEach((btn) => {
    const selected = draftPrefs.tags.includes(btn.dataset.tag);
    btn.classList.toggle("selected", selected);
    btn.setAttribute("aria-pressed", selected);
  });
}

function openPrefsModal(event) {
  draftPrefs = { year: prefs.year || "", tags: [...(prefs.tags || [])] };
  syncPrefsUI();
  showDialog(prefsModal, event.currentTarget);
}

// Events
document.querySelectorAll(".nav-tab").forEach((tab) => {
  tab.addEventListener("click", () => {
    currentView = tab.dataset.view;
    render();
    window.scrollTo(0, 0);
  });
});

document.getElementById("brandHome").addEventListener("click", (e) => {
  e.preventDefault();
  currentView = "explore";
  render();
  window.scrollTo(0, 0);
});

document.querySelectorAll(".pill").forEach((pill) => {
  pill.addEventListener("click", () => {
    currentCategory = pill.dataset.category;
    render();
  });
});

searchInput.addEventListener("input", (e) => {
  currentQuery = e.target.value;
  render();
});

sortSelect.addEventListener("change", (e) => {
  currentSort = e.target.value;
  render();
});

cardsGrid.addEventListener("click", (e) => {
  if (e.target.id === "resetFilters") {
    searchInput.value = currentQuery = "";
    currentCategory = "全部";
    if (currentView === "saved") planFilter = "";
    render();
    searchInput.focus();
    return;
  }
  const planBtn = e.target.closest("[data-plan-id]");
  if (planBtn) return openPlan(planBtn.dataset.planId, planBtn);
  const saveBtn = e.target.closest("[data-save-id]");
  if (saveBtn) {
    e.stopPropagation();
    const restore = restoreAfterRender(saveBtn);
    const id = saveBtn.dataset.saveId;
    if (!toggleSaved(id)) return;
    render();
    restore();
    return;
  }
  const card = e.target.closest(".card");
  if (card) {
    const item = allOpportunities.find((o) => o.id === card.dataset.id);
    if (item) openDetailModal(item);
  }
});

calendarView.addEventListener("click", (e) => {
  const icsBtn = e.target.closest("[data-ics-id]");
  if (icsBtn) {
    const item = allOpportunities.find((o) => o.id === icsBtn.dataset.icsId);
    if (item) downloadICS(item);
    return;
  }
  const openBtn = e.target.closest("[data-open-id]");
  if (openBtn) {
    const item = allOpportunities.find((o) => o.id === openBtn.dataset.openId);
    if (item) openDetailModal(item);
  }
});

for (const dialog of [detailModal, prefsModal, backupModal]) {
  dialog.querySelector(".modal-close").addEventListener("click", () => dialog.close());
  dialog.addEventListener("click", event => { if (event.target === dialog) dialog.close(); });
}
document.getElementById("modalIcsBtn").addEventListener("click", () => { if (activeOpportunity) downloadICS(activeOpportunity); });
document.getElementById("modalSaveBtn").addEventListener("click", () => {
  if (!activeOpportunity) return;
  if (!toggleSaved(activeOpportunity.id)) return;
  updateModalSave();
  render();
});

document.getElementById("openPrefsBtn").addEventListener("click", openPrefsModal);

document.getElementById("yearOptions").addEventListener("click", (e) => {
  const btn = e.target.closest("[data-year]");
  if (!btn) return;
  draftPrefs.year = btn.dataset.year;
  syncPrefsUI();
});

document.getElementById("tagOptions").addEventListener("click", (e) => {
  const btn = e.target.closest("[data-tag]");
  if (!btn) return;
  const tag = btn.dataset.tag;
  if (draftPrefs.tags.includes(tag)) draftPrefs.tags = draftPrefs.tags.filter((t) => t !== tag);
  else draftPrefs.tags.push(tag);
  syncPrefsUI();
});

document.getElementById("savePrefsBtn").addEventListener("click", () => {
  prefs = draftPrefs;
  saveSetting(STORAGE_PREFS, prefs);
  prefsModal.close();
  render();
});

document.getElementById("clearPrefsBtn").addEventListener("click", () => {
  draftPrefs = { year: "", tags: [] };
  prefs = { year: "", tags: [] };
  saveSetting(STORAGE_PREFS, prefs);
  syncPrefsUI();
  render();
});

function showFeedNotice(message, canRetry) {
  feedStatus.textContent = message;
  feedNotice.classList.toggle("hidden", !message);
  retryFeed.classList.toggle("hidden", !canRetry);
}

function backupWarning() {
  return backupDate ? `現正顯示 ${backupDate} 更新嘅清單副本。資料可能已過時，請核對最新公告。` : "";
}

function saveFeed({ lastUpdated, opportunities, skipped }) {
  // Cache only a complete public list, never search terms, bookmarks or preferences.
  if (skipped) return;
  try {
    if (!opportunities.length) localStorage.removeItem(STORAGE_FEED);
    else if (lastUpdated && lastUpdated <= clock.day) {
      localStorage.setItem(STORAGE_FEED, JSON.stringify({ lastUpdated, opportunities }));
    }
  } catch {
    // Optional backup. A storage quota or private mode must not prevent a live update.
  }
}

function applyFeed(data, fromBackup = false) {
  clock = hongKongClock();
  backupDate = fromBackup ? data.lastUpdated : null;
  allOpportunities = data.opportunities;
  feedReady = allOpportunities.length > 0;
  lastUpdatedEl.textContent = data.lastUpdated || "—";
  refreshList();

  // A student can open a cached or partial item while the replacement is in flight.
  if (detailModal.open && activeOpportunity) {
    const next = allOpportunities.find(row => row.id === activeOpportunity.id);
    if (!next) {
      activeOpportunity = null;
      detailModal.close();
      return "清單已更新，剛才查看嘅機會暫時未列出。";
    }
    const changed = JSON.stringify(next) !== JSON.stringify(activeOpportunity);
    renderDetail(next);
    document.getElementById("modalUpdate").textContent = changed
      ? "呢個項目啱啱更新咗，請重新核對日期、資格同公告。" : backupWarning();
  }
  return "";
}

function restoreFeed() {
  if (feedReady) return;
  let backup;
  try {
    backup = RadarFeed.readBackup(localStorage.getItem(STORAGE_FEED), hongKongClock().day);
  } catch {
    return; // localStorage may be unavailable.
  }
  if (backup) applyFeed(backup, true);
}

async function loadFeed() {
  // The notice lives outside the views, so a tab change cannot dismiss an error.
  const retrying = document.activeElement === retryFeed;
  if (retrying) feedStatus.focus();
  showFeedNotice("載入機會中…" + backupWarning(), false);
  const controller = new AbortController();
  const slow = setTimeout(() => {
    restoreFeed();
    showFeedNotice("網絡較慢，仍在載入機會…" + backupWarning(), false);
  }, 2000);
  const timeout = setTimeout(() => controller.abort(), 12000);
  let data;
  try {
    const response = await fetch(FEED_URL, { cache: "no-cache", signal: controller.signal });
    if (!response.ok) throw new Error("HTTP " + response.status);
    data = RadarFeed.read(await response.json());
  } catch {
    restoreFeed();
    let message = "暫時未能載入機會，請稍後再試。";
    if (feedReady) message = "暫時未能更新資料。" + (backupWarning() || "以下保留上次載入嘅機會。");
    showFeedNotice(message, true);
    if (document.activeElement === feedStatus) retryFeed.focus();
    return;
  } finally {
    clearTimeout(slow);
    clearTimeout(timeout);
  }

  const returnFocus = document.activeElement === feedStatus;
  let message = applyFeed(data);
  saveFeed(data);
  if (!feedReady) message += "暫時未有機會，請稍後再查看。";
  else if (data.skipped) message += `有 ${data.skipped} 項資料未能顯示，其他機會仍可瀏覽。`;
  showFeedNotice(message, !feedReady || data.skipped > 0);
  if (returnFocus) {
    const target = currentView === "calendar" ? calendarView.querySelector("[data-open-id]") : searchInput;
    (feedReady && target ? target : retryFeed).focus();
  }
}

// Leave the static full-page recovery link available if a script failed to load.
if (clock && typeof RadarFeed !== "undefined" && planStore) {
  initPlanner();
  document.getElementById("reloadPage").classList.add("hidden");
  setInterval(refreshClock, 30000);
  document.addEventListener("visibilitychange", refreshClock);
  retryFeed.addEventListener("click", loadFeed);
  render();
  loadFeed();
}
