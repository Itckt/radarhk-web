# Radar HK (`https://radarhk.app`)

香港大專生機會雷達 — 一站整理香港大專生比賽、實習、獎學金及創業機會，每篇附官方來源，並支援一鍵加入手機日曆（`.ics`）。

## 結構（零依賴純靜態網站，Windows / Mac / 手機 / Antigravity 通用）
- `index.html` — 主頁面
- `styles.css` — 介面樣式
- `app.js` — 搜尋、分類、個人化配對排序、收藏與 `.ics` 日曆匯出邏輯
- `opportunities.json` — 機會清單資料庫（新增或更新項目只需編輯此檔）
- `CNAME` — 綁定自訂網域 `radarhk.app`

## 截止日期與測試

- 倒數按香港曆日計算，跨日後會自動更新。實際截止時間及時區請以主辦方公告為準。
- deadlines.js 會將截止日匯出為一日全天活動，並保留截止備註。院校自訂日期（campus）及大學提名日期（nomination）不提供通用學生提醒。
- 在專案根目錄執行 node --test 即可測試日期與日曆匯出，毋須安裝套件。

## 草稿審閱

保留現有 `opportunities.json` 做比較起點，先喺另一個本機檔案編輯草稿。執行 `node scripts/check-feed.cjs --review ../draft.json` 睇改動、香港時間、院校要求同來源差異。單獨執行 `node scripts/check-feed.cjs --review` 可以檢視現有清單。

工具只會讀取本機檔案同輸出報告。請人手查閱當年公告，再決定有冇需要更新。用法、核對紀錄同結束碼見[維護者審閱指南](scripts/REVIEW.zh-HK.md)。

## 更新資料流程
1. 編輯 `opportunities.json` 新增或更新項目，並更新 `lastUpdated`。
2. `git add opportunities.json && git commit -m "Update opportunities" && git push`
3. GitHub Pages 會自動於約 30 秒內更新 `https://radarhk.app`（香港 IP 免 VPN 即可正常存取）。
