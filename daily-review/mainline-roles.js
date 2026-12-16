(() => {
  "use strict";

  function canSortByTime(rows) {
    return rows.every((row) => row.time);
  }

  function describe(scope, theme, membership, eligible, review, day) {
    if (!scope || !theme) return { rows: new Map(), up: null, down: null };
    const rows = new Map();
    const dates = new Set(scope.dates);
    const historical = new Map();
    for (const event of review.events) {
      if (event.direction === "up" && event.sealed && dates.has(event.date)) {
        historical.set(event.date + "|" + event.symbol, event);
      }
    }
    for (const event of scope.events) {
      if (!event.sealed || !membership.membersByDate[event.date]?.[event.symbol]?.includes(theme.code)) continue;
      const session = historical.get(event.date + "|" + event.symbol);
      const role = rows.get(event.symbol);
      if (!role || event.date < role.date) {
        rows.set(event.symbol, {
          date: event.date, time: session?.firstSealTime, height: session?.height,
          cap: role?.cap ?? session?.marketCap, capDay: role?.capDay ?? (session?.marketCap ? event.date : null), labels: []
        });
      } else if (session?.marketCap && event.date > (role.capDay || "")) {
        role.cap = session.marketCap;
        role.capDay = event.date;
      }
    }

    const ordered = [...rows.values()].sort((a, b) => a.date.localeCompare(b.date));
    const early = ordered.filter((row) => row.date === ordered[0]?.date);
    const hasTimes = early.length > 0 && canSortByTime(early);
    const firstHeight = Math.max(0, ...early.map((row) => row.height || 0));
    const earliest = hasTimes ? early.map((row) => row.time).sort()[0] : null;
    if (ordered.length >= 2 && early.length) {
      for (const row of early) {
        if ((firstHeight > 0 && row.height === firstHeight) || (hasTimes && row.time === earliest)) {
          row.labels.push("领涨候选");
        } else if (hasTimes && row.time > earliest && row.height < firstHeight) {
          row.labels.push("后排候选");
        }
      }
      if (early.length >= 2) {
        for (const row of ordered.slice(early.length)) row.labels.push("补涨候选");
      }
    }

    const sized = ordered.filter((row) => Number.isFinite(row.cap) && row.cap > 0)
      .sort((a, b) => b.cap - a.cap);
    if (sized.length >= 4) {
      const minimumCap = sized[Math.ceil(sized.length / 4) - 1].cap;
      for (const row of sized) {
        if (row.cap >= minimumCap) row.labels.push("中军候选");
      }
    }

    const positive = scope.events.filter((event) => event.date === day && event.sealed &&
      membership.membersByDate[day]?.[event.symbol]?.includes(theme.code));
    const eligibleDay = eligible?.dates?.indexOf(day) ?? -1;
    const intervals = eligible?.members?.[theme.code];
    let down = null;
    if (eligibleDay >= 0 && Array.isArray(intervals) && review.dates.includes(day)) {
      const members = new Set(intervals.filter(([, start, end]) => start <= eligibleDay && eligibleDay < end)
        .map(([symbol]) => symbol));
      down = new Set(review.events.filter((event) => event.date === day && event.direction === "down" &&
        event.sealed && members.has(event.symbol)).map((event) => event.symbol)).size;
    }
    return { rows, up: new Set(positive.map((event) => event.symbol)).size, down };
  }

  window.MainlineRoles = { describe };
})();
