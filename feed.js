// Shared by the static page and the offline feed checks.
const RadarFeed = (() => {
  const categories = new Set(["比賽", "實習", "獎學金", "創業"]);
  const hasText = value => typeof value === "string" && value.trim().length > 0;
  const textList = value => Array.isArray(value) && value.every(hasText);

  function validDate(value) {
    if (!hasText(value) || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const date = new Date(value);
    return Number.isFinite(date.getTime()) && date.toISOString().startsWith(value);
  }

  function validSource(value) {
    // Require an explicit authority. URL alone silently repairs missing hosts and empty credentials.
    if (!hasText(value) || !/^https:\/\/[^/?#@%]+(?:[/?#]|$)/i.test(value) ||
        /[\s\\\p{Cc}\p{Cf}]/u.test(value)) return false;
    try {
      const { hostname } = new URL(value);
      // Programme notices use public DNS names, never IP literals or local hosts.
      const labels = hostname.split(".");
      return labels.length > 1 && hostname.length <= 253 &&
        !/^(?:\d+|localhost|local|internal|lan)$/.test(labels.at(-1)) &&
        labels.every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label));
    } catch {
      return false;
    }
  }

  function validCheck(record, updated) {
    return record.verifiedOn === undefined ||
      (validDate(record.verifiedOn) && (!updated || record.verifiedOn <= updated));
  }

  function validTime(time) {
    return time === undefined || (typeof time === "string" && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time));
  }

  function validCampus(campus, nomination, updated) {
    if (!hasText(campus?.label) || !validSource(campus.url) || !validCheck(campus, updated)) return false;
    // Older feeds put the entire announcement in the label. Never parse a date out of it.
    if (campus.deadline === undefined) {
      return [campus.detail, campus.deadlineTime, campus.contactBy].every(value => value === undefined);
    }
    if (!hasText(campus.detail) || !validTime(campus.deadlineTime)) return false;
    if (campus.deadline === null) return campus.deadlineTime === undefined && campus.contactBy === undefined;
    if (campus.contactBy !== undefined && typeof campus.contactBy !== "boolean") return false;
    return validDate(campus.deadline) && (!nomination || campus.deadline <= nomination);
  }

  function validItem(item, updated) {
    if (!item || !hasText(item.id) || !/^[a-z0-9][a-z0-9_-]*$/i.test(item.id)) return false;
    if (item.recommend !== undefined && typeof item.recommend !== "boolean") return false;
    if (![item.title, item.organizer, item.summary].every(hasText) ||
        !categories.has(item.category) || !validCheck(item, updated)) return false;
    if (item.sourceNote !== undefined && !hasText(item.sourceNote)) return false;
    if (item.extraSource !== undefined &&
        (!hasText(item.extraSource?.label) || !validSource(item.extraSource.url))) return false;
    if (item.url === null) {
      if (item.deadlineType !== "unknown" || !item.sourceNote || item.verifiedOn || item.extraSource) return false;
    } else if (!validSource(item.url)) return false;
    if (![item.tags, item.years].every(value => value === undefined || textList(value))) return false;
    if (![item.benefit, item.eligibility, item.deadlineNote].every(
      value => value === undefined || typeof value === "string")) return false;

    // A date on a nomination belongs to the university, never to the student.
    if (item.deadlineType === undefined) {
      return validDate(item.deadline) && validTime(item.deadlineTime) && item.campusExamples === undefined &&
        (item.opensOn === undefined || (validDate(item.opensOn) && item.opensOn <= item.deadline));
    }
    if (item.opensOn !== undefined || item.deadlineTime !== undefined) return false;
    if (item.deadlineType === "unknown") {
      return item.deadline === null && hasText(item.deadlineNote) && item.campusExamples === undefined;
    }
    if (item.deadlineType === "campus") {
      if (item.deadline !== null) return false;
    } else if (item.deadlineType === "nomination") {
      if (!validDate(item.deadline)) return false;
    } else {
      return false;
    }
    if (!hasText(item.deadlineNote) || !Array.isArray(item.campusExamples)) return false;
    const schools = new Set();
    for (const campus of item.campusExamples) {
      if (!validCampus(campus, item.deadline, updated)) return false;
      const name = campus.label.trim().normalize("NFKC").toLowerCase();
      if (schools.has(name)) return false;
      schools.add(name);
    }
    return true;
  }

  function read(data) {
    if (!Array.isArray(data?.opportunities)) throw new TypeError("Missing opportunity list");
    const lastUpdated = validDate(data.lastUpdated) ? data.lastUpdated : null;
    const seen = new Set();
    const opportunities = data.opportunities.filter(item => {
      if (!validItem(item, lastUpdated) || seen.has(item.id)) return false;
      seen.add(item.id);
      return true;
    });
    const skipped = data.opportunities.length - opportunities.length;
    if (skipped && !opportunities.length) throw new TypeError("No valid opportunities");
    return { opportunities, skipped, lastUpdated };
  }

  function readBackup(raw, today) {
    // Storage can be edited or left over from an older schema. Revalidate every row.
    try {
      const data = read(JSON.parse(raw));
      return data.opportunities.length && !data.skipped && data.lastUpdated && data.lastUpdated <= today
        ? data : null;
    } catch {
      return null;
    }
  }

  return { read, readBackup, validItem, validSource, validDate };
})();

if (typeof module !== "undefined") module.exports = RadarFeed;
