# Radar HK (`https://radarhk.app`)

香港大專生機會雷達 — 一站整理香港大專生比賽、實習、獎學金及創業機會，每篇附官方來源，並支援一鍵加入手機日曆（`.ics`）。

## 結構（零依賴純靜態網站，Windows / Mac / 手機 / Antigravity 通用）
- `index.html` — 主頁面
- `styles.css` — 介面樣式
- `app.js` — 搜尋、分類、個人化配對排序、收藏與 `.ics` 日曆匯出邏輯
- `data/opportunities.json` — 機會清單資料庫（新增或更新項目只需編輯此檔）
- `CNAME` — 綁定自訂網域 `radarhk.app`

## 更新資料流程
1. 編輯 `data/opportunities.json` 新增或更新項目，並更新 `lastUpdated`。
2. `git add data/opportunities.json && git commit -m "Update opportunities" && git push`
3. GitHub Pages 會自動於約 30 秒內更新 `https://radarhk.app`（香港 IP 免 VPN 即可正常存取）。
