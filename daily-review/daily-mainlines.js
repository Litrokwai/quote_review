(() => {
  "use strict";

  const root = document.getElementById("daily-mainlines");
  const dateSelect = document.getElementById("mainline-date");
  if (!root || !dateSelect) return;

  const read = (id) => {
    const source = document.getElementById(id)?.textContent.trim();
    return source ? JSON.parse(source) : {};
  };
  const factor = read("limit-factor-data");
  const memberships = read("limit-factor-concepts");
  const eligible = read("mainline-eligible-members");
  const review = read("embedded-data");
  const returns = read("concept-daily-returns");
  const sealOrders = read("seal-orders-data").orders || {};
  const rows = document.getElementById("daily-mainlines-rows");
  const other = document.getElementById("daily-mainlines-other");
  const add = document.getElementById("daily-mainlines-add");
  const status = document.getElementById("daily-mainlines-status");
  const storageKey = "quote-review:daily-mainlines:v1";
  const integer = new Intl.NumberFormat("zh-CN");
  const decimal = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 2 });
  const percent = new Intl.NumberFormat("zh-CN", { style: "percent", maximumFractionDigits: 2 });
  const signed = new Intl.NumberFormat("zh-CN", { style: "percent", maximumFractionDigits: 2, signDisplay: "exceptZero" });
  const dateIndex = new Map((factor.dates || []).map((day, index) => [day, index]));
  const eligibleIndex = new Map((eligible.dates || []).map((day, index) => [day, index]));
  const returnIndex = new Map((returns.dates || []).map((day, index) => [day, index]));
  const reviewDates = new Set(review.dates || []);
  const candidatesByDate = new Map();
  let inMemory = {};
  let activeDay = "";
  let overviewDay = "";

  try {
    inMemory = JSON.parse(window.localStorage.getItem(storageKey) || "{}") || {};
  } catch {
    status.textContent = "当前浏览器无法读取已保存的复盘记录。";
  }

  function append(parent, tag, text, className) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    node.textContent = text;
    parent.append(node);
    return node;
  }

  function formatAmount(amount) {
    if (amount >= 1e8) return decimal.format(amount / 1e8) + " 亿元";
    if (amount >= 1e4) return decimal.format(amount / 1e4) + " 万元";
    return decimal.format(amount) + " 元";
  }

  function summaryFor(day) {
    if (candidatesByDate.has(day)) return candidatesByDate.get(day);
    const last = dateIndex.get(day);
    if (last === undefined) return [];
    const windowDates = factor.dates.slice(Math.max(0, last - 4), last + 1);
    const window = new Set(windowDates);
    const eligibleDay = eligibleIndex.get(day);
    const eligibleStart = eligibleIndex.get(windowDates[0]);
    const completeWindow = windowDates.length === 5 && eligibleStart !== undefined &&
      windowDates.every((date, index) => eligible.dates[eligibleStart + index] === date);
    const touchedByConcept = new Map();
    for (const event of factor.events || []) {
      if (!event.sealed || !window.has(event.date)) continue;
      const codes = memberships.membersByDate?.[event.date]?.[event.symbol] || [];
      for (const code of codes) {
        if (!touchedByConcept.has(code)) {
          touchedByConcept.set(code, { today: new Set(), window: new Set() });
        }
        const grouped = touchedByConcept.get(code);
        grouped.window.add(event.symbol);
        if (event.date === day) grouped.today.add(event.symbol);
      }
    }
    const down = (review.events || []).filter((event) => event.date === day && event.direction === "down" && event.sealed)
      .map((event) => event.symbol);

    const results = [];
    for (const [code, grouped] of touchedByConcept) {
      if (!grouped.today.size) continue;
      const members = new Set();
      const recentMembers = new Set();
      const intervals = eligible.members?.[code] || [];
      for (const [symbol, start, stop] of intervals) {
        if (eligibleDay !== undefined && start <= eligibleDay && eligibleDay < stop) members.add(symbol);
        if (completeWindow && start < eligibleStart + 5 && stop > eligibleStart) recentMembers.add(symbol);
      }
      const memberCount = members.size && [...grouped.today].every((symbol) => members.has(symbol)) ? members.size : null;
      const recentCount = recentMembers.size && [...grouped.window].every((symbol) => recentMembers.has(symbol)) ? recentMembers.size : null;
      const negative = memberCount !== null && reviewDates.has(day) ? [...new Set(down.filter((symbol) => members.has(symbol)))] : null;
      const daily = returns.concepts?.[code];
      results.push({
        code, name: memberships.concepts?.[code] || daily?.name || code,
        positive: [...grouped.today], negative,
        memberCount, coverage: memberCount === null ? null : grouped.today.size / memberCount,
        recentStockCount: grouped.window.size, recentCount,
        dailyReturn: daily?.returns?.[returnIndex.get(day)]
      });
    }
    results.sort((a, b) => (b.coverage ?? -1) - (a.coverage ?? -1) ||
      b.positive.length - a.positive.length || a.code.localeCompare(b.code));
    candidatesByDate.set(day, results);
    return results;
  }

  function save(day, code, selected, note) {
    const current = inMemory[day] ||= {};
    if (!selected && !note.trim()) delete current[code];
    else current[code] = { selected, note };
    if (!Object.keys(current).length) delete inMemory[day];
    try {
      window.localStorage.setItem(storageKey, JSON.stringify(inMemory));
      status.textContent = "清单与备注已保存到当前浏览器。";
    } catch {
      status.textContent = "当前浏览器无法保存。记录仅在本次打开期间有效。";
    }
    if (overviewDay === day) renderOverview(day);
  }

  function jumpToTheme(code) {
    const search = document.getElementById("mainline-theme-search");
    const table = document.getElementById("mainline-theme-rows");
    const minimum = document.getElementById("mainline-minimum");
    if (!search || !table) return;
    search.value = code;
    search.dispatchEvent(new Event("input", { bubbles: true }));
    let target = [...table.querySelectorAll("[data-theme]")].find((item) => item.dataset.theme === code);
    if (!target && minimum && minimum.value !== "0") {
      minimum.value = "0";
      minimum.dispatchEvent(new Event("change", { bubbles: true }));
      target = [...table.querySelectorAll("[data-theme]")].find((item) => item.dataset.theme === code);
    }
    if (!target) return;
    target.click();
    document.getElementById("mainline-members-title")?.scrollIntoView({ block: "start" });
  }

  function addShare(cell, numerator, denominator) {
    if (!denominator) {
      cell.textContent = "—";
      return;
    }
    append(cell, "strong", percent.format(numerator / denominator), "mainline-coverage-rate");
    append(cell, "span", integer.format(numerator) + " / " + integer.format(denominator) + " 只", "mainline-samples");
  }

  function addSealAmount(cell, day, symbols, direction) {
    const label = direction === "up" ? "涨停 " : "跌停 ";
    if (!symbols) {
      append(cell, "span", label + "—", "mainline-samples");
      return;
    }
    if (!symbols.length) {
      append(cell, "span", label + "0 元", "mainline-samples");
      return;
    }
    let total = 0;
    let covered = 0;
    for (const symbol of symbols) {
      const amount = sealOrders[day + "|" + symbol + "|" + direction]?.amount;
      if (Number.isFinite(amount) && amount >= 0) {
        total += amount;
        covered += 1;
      }
    }
    append(cell, "span", label + (covered ? formatAmount(total) + " · " + covered + "/" + symbols.length + " 只" : "—"), "mainline-samples");
  }

  function rankedFor(day, count) {
    return summaryFor(day).filter((item) => item.positive.length >= 3 && item.coverage !== null).slice(0, count);
  }

  function renderOverview(day) {
    const target = document.getElementById("review-mainline-summary");
    if (!target) return;
    overviewDay = day;
    const saved = inMemory[day] || {};
    const all = summaryFor(day);
    const chosen = new Map(rankedFor(day, 3).map((item) => [item.code, item]));
    for (const code of Object.keys(saved)) {
      if (!saved[code]?.selected || chosen.has(code)) continue;
      const item = all.find((entry) => entry.code === code);
      chosen.set(code, item || { code, name: memberships.concepts?.[code] || code, positive: [], coverage: null });
    }

    target.replaceChildren();
    if (!chosen.size) {
      append(target, "p", "当日暂无达到条件的主线。", "panel-subtitle");
      return;
    }
    const list = append(target, "ul", "", "daily-mainlines-overview");
    for (const item of chosen.values()) {
      const line = append(list, "li", "");
      const button = append(line, "button", "", "control");
      button.type = "button";
      append(button, "strong", item.name);
      const coverage = Number.isFinite(item.coverage) ? percent.format(item.coverage) : "—";
      const detail = integer.format(item.positive.length) + " 只封板 · 覆盖率 " + coverage;
      append(button, "span", detail + (saved[item.code]?.selected ? " · 已选" : ""), "panel-subtitle");
      button.addEventListener("click", () => {
        document.dispatchEvent(new CustomEvent("quote-review:open-mainline", {
          detail: { date: day, code: item.code }
        }));
      });
    }
  }

  function open({ date, code } = {}) {
    if (!date || !code || ![...dateSelect.options].some((option) => option.value === date)) return;
    if (dateSelect.value !== date) {
      dateSelect.value = date;
      dateSelect.dispatchEvent(new Event("change", { bubbles: true }));
    }
    jumpToTheme(code);
  }

  function render() {
    if (activeDay !== dateSelect.value) status.textContent = "";
    activeDay = dateSelect.value;
    const all = summaryFor(activeDay);
    const stored = inMemory[activeDay] || {};
    const top = rankedFor(activeDay, 5);
    const shownByCode = new Map(top.map((item) => [item.code, item]));
    for (const code of Object.keys(stored)) {
      if (shownByCode.has(code)) continue;
      const matching = all.find((item) => item.code === code);
      shownByCode.set(code, matching || { code, name: memberships.concepts?.[code] || code, positive: [], negative: null });
    }
    const shown = [...shownByCode.values()];
    const excluded = all.filter((item) => !shownByCode.has(item.code));
    other.replaceChildren();
    append(other, "option", "另选概念").value = "";
    for (const item of excluded) append(other, "option", item.name).value = item.code;
    other.disabled = !excluded.length;
    add.disabled = true;
    document.getElementById("daily-mainlines-date").textContent = activeDay ||
      "暂无交易日";
    rows.replaceChildren();
    if (!shown.length) {
      const cell = rows.insertRow().insertCell();
      cell.colSpan = 8;
      cell.className = "empty-cell";
      cell.textContent = "当天没有达到条件的概念。可从下拉列表另选。";
      return;
    }

    for (const item of shown) {
      const day = activeDay;
      const row = rows.insertRow();
      const current = stored[item.code] || {};
      const selection = append(row.insertCell(), "input", "");
      selection.type = "checkbox";
      selection.checked = Boolean(current.selected);
      selection.setAttribute("aria-label", "选中" + item.name);
      row.classList.toggle("is-selected", selection.checked);
      const theme = append(row.insertCell(), "button", item.name);
      theme.type = "button";
      theme.disabled = !item.positive.length;
      theme.addEventListener("click", () => jumpToTheme(item.code));
      row.insertCell().textContent = integer.format(item.positive.length) + " / " +
        (item.negative === null ? "—" : integer.format(item.negative.length));
      addShare(row.insertCell(), item.positive.length, item.memberCount);
      row.insertCell().textContent = Number.isFinite(item.dailyReturn) ? signed.format(item.dailyReturn / 100) : "—";
      const orders = row.insertCell();
      addSealAmount(orders, day, item.positive, "up");
      addSealAmount(orders, day, item.negative, "down");
      addShare(row.insertCell(), item.recentStockCount, item.recentCount);
      const note = append(row.insertCell(), "input", "", "daily-mainlines-note");
      note.type = "text";
      note.maxLength = 500;
      note.value = current.note || "";
      note.placeholder = "添加备注";
      note.setAttribute("aria-label", item.name + "复盘备注");
      selection.addEventListener("change", () => {
        row.classList.toggle("is-selected", selection.checked);
        save(day, item.code, selection.checked, note.value);
        if (!selection.checked && !note.value.trim() && !top.some((entry) => entry.code === item.code)) render();
      });
      note.addEventListener("input", () => save(day, item.code, selection.checked, note.value));
    }
  }

  dateSelect.addEventListener("change", render);
  other.addEventListener("change", () => { add.disabled = !other.value; });
  add.addEventListener("click", () => {
    if (!other.value || !activeDay) return;
    save(activeDay, other.value, true, "");
    render();
  });
  document.addEventListener("quote-review:open-mainline", (event) => {
    window.requestAnimationFrame(() => open(event.detail));
  });
  window.DailyMainlines = { render, renderOverview, open, summaryFor };
  render();
  renderOverview(document.getElementById("review-date")?.value || dateSelect.value);
})();

