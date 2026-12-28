// Deadlines in the feed are calendar dates. Preserve the organizer's time notes.
const RadarDeadlines = (() => {
  const hkDate = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Hong_Kong", year: "numeric", month: "2-digit", day: "2-digit"
  });
  const hkTime = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Hong_Kong", hour: "2-digit", minute: "2-digit", hourCycle: "h23"
  });

  function hongKongDay(now = new Date()) {
    const parts = Object.fromEntries(hkDate.formatToParts(now).map(p => [p.type, p.value]));
    return [parts.year, parts.month, parts.day].join("-");
  }

  function daysUntil(deadline, today = hongKongDay()) {
    // ISO date-only strings parse as UTC, avoiding the device's DST transitions.
    return (Date.parse(deadline) - Date.parse(today)) / 86400000;
  }

  function hasCampusDeadlines(item) {
    return item.deadlineType === "campus" || item.deadlineType === "nomination";
  }

  function hongKongClock(now = new Date()) {
    return { day: hongKongDay(now), time: hkTime.format(now) };
  }

  // Never infer a time for a date-only notice. Stop offering reminders at the stated minute.
  function hasPassed(record, clock) {
    return Boolean(record.deadline && (record.deadline < clock.day ||
      (record.deadline === clock.day && record.deadlineTime && record.deadlineTime <= clock.time)));
  }

  function status(item, clock) {
    if (item.deadlineType === "unknown") return "unknown";
    if (hasPassed(item, clock)) return "closed";
    if (hasCampusDeadlines(item)) {
      // The listed schools are examples. Other institutions may have different deadlines.
      const examples = item.campusExamples;
      return examples?.length && examples.every(c => hasPassed(c, clock)) ? "listedPast" : "campus";
    }
    if (item.opensOn && item.opensOn > clock.day) return "notYet";
    return "dated";
  }

  function hasVerification(record, clock) {
    return Boolean(record.url && record.verifiedOn && record.verifiedOn <= clock.day);
  }

  function canExport(item, clock) {
    return Boolean(!item.deadlineType && item.deadline && !hasPassed(item, clock) && hasVerification(item, clock));
  }

  function escapeText(value) {
    return String(value).replace(/\\/g, "\\\\").replace(/\r\n?|\n/g, "\\n")
      .replace(/[,;]/g, char => "\\" + char);
  }

  function foldLine(line) {
    const encoder = new TextEncoder();
    let output = "", bytes = 0;
    for (const char of line) {
      const length = encoder.encode(char).length;
      if (bytes + length > 75) {
        output += "\r\n ";
        bytes = 1;
      }
      output += char;
      bytes += length;
    }
    return output;
  }

  function makeICS(item, now = new Date()) {
    if (item.deadlineType || !item.url || !/^\d{4}-\d{2}-\d{2}$/.test(item.deadline)) return null;
    const day = new Date(item.deadline);
    if (!Number.isFinite(day.getTime()) || !day.toISOString().startsWith(item.deadline)) return null;
    // DTEND is exclusive. One all-day reminder ends at the start of the next date.
    day.setUTCDate(day.getUTCDate() + 1);
    const url = item.url.replace(/[\r\n]/g, "");
    const description = [
      item.organizer + " - " + item.summary, item.deadlineNote,
      item.deadlineTime ? "截止時間（香港）：" + item.deadlineTime : "此為全天提醒，實際截止時刻請查閱公告。",
      "官方來源：" + url,
      "整理自 Radar HK (https://radarhk.app)"
    ].filter(Boolean).join("\n");
    return [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "PRODID:-//Radar HK//Opportunities//ZH",
      "BEGIN:VEVENT",
      "UID:" + escapeText(item.id) + "@radarhk.app",
      "DTSTAMP:" + now.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, ""),
      "DTSTART;VALUE=DATE:" + item.deadline.replace(/-/g, ""),
      "DTEND;VALUE=DATE:" + day.toISOString().slice(0, 10).replace(/-/g, ""),
      "SUMMARY:[截止] " + escapeText(item.title),
      "DESCRIPTION:" + escapeText(description),
      "URL:" + url,
      "END:VEVENT",
      "END:VCALENDAR"
    ].map(foldLine).join("\r\n") + "\r\n";
  }

  return { hongKongDay, daysUntil, hasCampusDeadlines, makeICS,
    hongKongClock, hasPassed, status, hasVerification, canExport };
})();

if (typeof module !== "undefined") module.exports = RadarDeadlines;
