const STORAGE_SAVED = "radarhk_saved_ids_v1";
const STORAGE_PREFS = "radarhk_prefs_v1";

let allOpportunities = [];
let currentView = "explore";
let currentCategory = "全部";
let currentSort = "recommended";
let currentQuery = "";
let activeOpportunity = null;

const { hongKongDay, hasCampusDeadlines, makeICS } = RadarDeadlines;
let todayHK = hongKongDay();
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
const savedIds = new Set(readSetting(STORAGE_SAVED, isStringList, []));
let prefs = readSetting(STORAGE_PREFS, value => typeof value?.year === "string" && isStringList(value.tags),
  { year: "", tags: [] });

const cardsGrid = document.getElementById("cardsGrid");
const calendarView = document.getElementById("calendarView");
const toolbarSection = document.getElementById("toolbarSection");
const heroSection = document.getElementById("heroSection");
const resultCount = document.getElementById("resultCount");
const savedCountEl = document.getElementById("savedCount");
const lastUpdatedEl = document.getElementById("lastUpdated");
const searchInput = document.getElementById("searchInput");
const sortSelect = document.getElementById("sortSelect");
const prefBanner = document.getElementById("prefBanner");

function toggleSaved(id) {
  if (savedIds.has(id)) savedIds.delete(id);
  else savedIds.add(id);
  saveSetting(STORAGE_SAVED, [...savedIds]);
}

function daysUntil(dateStr) {
  return RadarDeadlines.daysUntil(dateStr, todayHK);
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

function refreshDay() {
  const nextDay = hongKongDay();
  if (nextDay === todayHK) return;
  todayHK = nextDay;
  if (!allOpportunities.length) return;
  render();
  if (activeOpportunity) renderModalBadges(activeOpportunity);
}

setInterval(refreshDay, 30000);
document.addEventListener("visibilitychange", refreshDay);

// Undated opportunities stay outside the chronological deadline list.
function compareDeadlines(a, b) {
  if (!a.deadline || !b.deadline) return Number(!a.deadline) - Number(!b.deadline);
  return a.deadline.localeCompare(b.deadline);
}

function deadlineBadge(item) {
  if (item.deadlineType === "campus") return { text: "按院校截止", cls: "" };
  if (!isNomination(item)) return getDaysBadge(daysUntil(item.deadline));
  return daysUntil(item.deadline) < 0
    ? { text: "提名已截止", cls: "expired" }
    : { text: "按院校截止", cls: "" };
}

function nominationLabel(item) {
  return `大學向主辦方提交提名：${formatDateHK(item.deadline)} 截止（只適用於大學）。`;
}

function scoreOpportunity(item) {
  let score = 0;
  if (item.deadline) {
    const days = daysUntil(item.deadline);
    if (days < 0) score -= 100;
    else if (!isNomination(item) && days <= 30) score += 20;
  }
  if (prefs.year && item.years && item.years.includes(prefs.year)) score += 30;
  if (prefs.tags && prefs.tags.length > 0 && item.tags) {
    for (const t of prefs.tags) {
      if (item.tags.includes(t)) score += 15;
    }
  }
  return score;
}

function getFilteredOpportunities() {
  let list = [...allOpportunities];
  if (currentView === "saved") {
    list = list.filter((item) => savedIds.has(item.id));
  }
  if (currentCategory !== "全部") {
    list = list.filter((item) => item.category === currentCategory);
  }
  if (currentQuery.trim()) {
    const q = currentQuery.trim().toLowerCase();
    list = list.filter((item) =>
      [item.title, item.organizer, item.summary, item.category, item.benefit, ...(item.tags || [])]
        .join(" ")
        .toLowerCase()
        .includes(q)
    );
  }

  if (currentSort === "soonest") {
    list.sort(compareDeadlines);
  } else if (currentSort === "latest") {
    list.sort((a, b) => compareDeadlines(b, a));
  } else {
    list.sort((a, b) => scoreOpportunity(b) - scoreOpportunity(a) || compareDeadlines(a, b));
  }
  // Keep campus-specific dates out of the chronological student deadline list.
  if (currentSort !== "recommended") {
    list.sort((a, b) => Number(hasCampusDeadlines(a)) - Number(hasCampusDeadlines(b)));
  }
  return list;
}

function renderPrefBanner() {
  if (!prefs.year && (!prefs.tags || prefs.tags.length === 0)) {
    prefBanner.classList.add("hidden");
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

function renderCards() {
  const list = getFilteredOpportunities();
  resultCount.textContent = `${list.length} 個機會`;

  if (list.length === 0) {
    cardsGrid.innerHTML = `<div class="empty-state">${
      currentView === "saved" && !currentQuery.trim() && currentCategory === "全部"
        ? "你暫時未收藏任何機會，去「探索機會」撳書籤記低心水項目啦！"
        : "搵唔到符合條件嘅機會，試下轉其他關鍵字或分類。"
    }</div>`;
    return;
  }

  cardsGrid.innerHTML = list
    .map((item) => {
      const badge = deadlineBadge(item);
      const isSaved = savedIds.has(item.id);
      return `
        <article class="card" data-id="${item.id}">
          <div class="card-top">
            <div>
              <span class="cat-badge cat-${item.category}">${item.category}</span>
              <p class="card-org">${item.organizer}</p>
            </div>
            <button class="save-icon-btn ${isSaved ? "saved" : ""}" data-save-id="${item.id}" title="${isSaved ? "取消收藏" : "收藏"}" aria-label="收藏" aria-pressed="${isSaved}">
              ${isSaved ? "🔖" : "☆"}
            </button>
          </div>
          <h3 class="card-title">${item.title}</h3>
          <p class="card-summary">${item.summary}</p>
          <div class="tag-row">
            ${(item.tags || []).map((t) => `<span class="tag">${t}</span>`).join("")}
          </div>
          <div class="card-footer">
            <span class="deadline-date">📅 ${hasCampusDeadlines(item) ? "學生申請" : formatDateHK(item.deadline) + "截止"}</span>
            <span class="days-pill ${badge.cls}">${badge.text}</span>
          </div>
        </article>
      `;
    })
    .join("");
}

function renderCalendar() {
  const sorted = [...allOpportunities].sort(compareDeadlines);
  const groups = new Map();
  for (const item of sorted) {
    let key = "校內申請期限因校而異";
    if (!hasCampusDeadlines(item)) {
      const [y, m] = item.deadline.split("-");
      key = `${y} 年 ${Number(m)} 月`;
    }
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
              const dateLabel = campus ? "各校" : Number(item.deadline.split("-")[2]) + " 日";
              const badge = deadlineBadge(item);
              return `
                <div class="calendar-item">
                  <div class="calendar-item-left">
                    <div class="cal-date-box">${dateLabel}</div>
                    <div>
                      <span class="cat-badge cat-${item.category}">${item.category}</span>
                      <strong> ${item.title}</strong>
                      <div class="muted">${item.organizer} · ${item.deadlineNote || ""}</div>
                      ${isNomination(item) ? `<div class="muted">${nominationLabel(item)}</div>` : ""}
                    </div>
                  </div>
                  <div class="calendar-actions">
                    <span class="days-pill ${badge.cls}">${badge.text}</span>
                    ${campus ? "" : `<button class="btn-secondary" data-ics-id="${item.id}" type="button">加入日曆</button>`}
                    <button class="btn-outline" data-open-id="${item.id}" type="button">詳情</button>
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

function render() {
  savedCountEl.textContent = savedIds.size;
  renderPrefBanner();
  if (currentView === "calendar") {
    heroSection.classList.add("hidden");
    toolbarSection.classList.add("hidden");
    cardsGrid.classList.add("hidden");
    calendarView.classList.remove("hidden");
    renderCalendar();
  } else {
    heroSection.classList.remove("hidden");
    toolbarSection.classList.remove("hidden");
    cardsGrid.classList.remove("hidden");
    calendarView.classList.add("hidden");
    renderCards();
  }
}

function downloadICS(item) {
  const ics = makeICS(item);
  if (!ics) return;

  const blob = new Blob([ics], { type: "text/calendar;charset=utf-8" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = `${item.id}.ics`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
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

function openDetailModal(item) {
  activeOpportunity = item;
  renderModalBadges(item);
  document.getElementById("modalTitle").textContent = item.title;
  document.getElementById("modalOrg").textContent = item.organizer;
  document.getElementById("modalSummary").textContent = item.summary;
  document.getElementById("modalEligibility").textContent = item.eligibility || "香港大專生";
  document.getElementById("modalBenefit").textContent = item.benefit || "詳見官方頁面";
  const deadlineEl = document.getElementById("modalDeadline");
  document.getElementById("modalIcsBtn").classList.toggle("hidden", hasCampusDeadlines(item));
  if (hasCampusDeadlines(item)) {
    deadlineEl.textContent = item.deadlineNote;
    for (const campus of item.campusExamples) {
      const row = document.createElement("div");
      const link = document.createElement("a");
      link.href = campus.url;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = campus.label + " ↗";
      row.appendChild(link);
      deadlineEl.appendChild(row);
    }
    if (isNomination(item)) {
      const nomination = document.createElement("div");
      nomination.textContent = nominationLabel(item);
      deadlineEl.appendChild(nomination);
    }
  } else {
    deadlineEl.textContent = `${formatDateHK(item.deadline)}${item.deadlineNote ? `（${item.deadlineNote}）` : ""}`;
  }
  const source = document.getElementById("modalSourceLink");
  source.href = item.url;
  source.textContent = item.deadlineType === "campus" ? "查看基金會官網 ↗" : "前往官方來源報名 ↗";
  document.getElementById("modalSaveBtn").textContent = savedIds.has(item.id) ? "已收藏 🔖" : "收藏";
  detailModal.classList.remove("hidden");
}

function closeDetailModal() {
  activeOpportunity = null;
  detailModal.classList.add("hidden");
}

// Prefs modal
const prefsModal = document.getElementById("prefsModal");
let draftPrefs = { year: "", tags: [] };

function syncPrefsUI() {
  document.querySelectorAll("#yearOptions .chip").forEach((btn) => {
    btn.classList.toggle("selected", btn.dataset.year === draftPrefs.year);
  });
  document.querySelectorAll("#tagOptions .chip").forEach((btn) => {
    btn.classList.toggle("selected", draftPrefs.tags.includes(btn.dataset.tag));
  });
}

function openPrefsModal() {
  draftPrefs = { year: prefs.year || "", tags: [...(prefs.tags || [])] };
  syncPrefsUI();
  prefsModal.classList.remove("hidden");
}

function closePrefsModal() {
  prefsModal.classList.add("hidden");
}

// Events
document.querySelectorAll(".nav-tab").forEach((tab) => {
  tab.addEventListener("click", () => {
    document.querySelectorAll(".nav-tab").forEach((t) => t.classList.remove("active"));
    tab.classList.add("active");
    currentView = tab.dataset.view;
    render();
  });
});

document.getElementById("brandHome").addEventListener("click", (e) => {
  e.preventDefault();
  document.querySelectorAll(".nav-tab").forEach((t) => t.classList.toggle("active", t.dataset.view === "explore"));
  currentView = "explore";
  render();
});

document.querySelectorAll(".pill").forEach((pill) => {
  pill.addEventListener("click", () => {
    document.querySelectorAll(".pill").forEach((p) => p.classList.remove("active"));
    pill.classList.add("active");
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
  const saveBtn = e.target.closest("[data-save-id]");
  if (saveBtn) {
    e.stopPropagation();
    const id = saveBtn.dataset.saveId;
    toggleSaved(id);
    render();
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

document.getElementById("closeDetailModal").addEventListener("click", closeDetailModal);
detailModal.addEventListener("click", (e) => { if (e.target === detailModal) closeDetailModal(); });
document.getElementById("modalIcsBtn").addEventListener("click", () => { if (activeOpportunity) downloadICS(activeOpportunity); });
document.getElementById("modalSaveBtn").addEventListener("click", () => {
  if (!activeOpportunity) return;
  toggleSaved(activeOpportunity.id);
  document.getElementById("modalSaveBtn").textContent = savedIds.has(activeOpportunity.id) ? "已收藏 🔖" : "收藏";
  render();
});

document.getElementById("openPrefsBtn").addEventListener("click", openPrefsModal);
document.getElementById("closePrefsModal").addEventListener("click", closePrefsModal);
prefsModal.addEventListener("click", (e) => { if (e.target === prefsModal) closePrefsModal(); });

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
  closePrefsModal();
  render();
});

document.getElementById("clearPrefsBtn").addEventListener("click", () => {
  draftPrefs = { year: "", tags: [] };
  prefs = { year: "", tags: [] };
  saveSetting(STORAGE_PREFS, prefs);
  syncPrefsUI();
  render();
});

// Load data
fetch("./opportunities.json", { cache: "no-cache" })
  .then((res) => res.json())
  .then((data) => {
    allOpportunities = data.opportunities || [];
    lastUpdatedEl.textContent = data.lastUpdated || "-";
    render();
  })
  .catch(() => {
    cardsGrid.innerHTML = '<div class="empty-state">暫時未能載入資料，請稍後重新整理。</div>';
  });

