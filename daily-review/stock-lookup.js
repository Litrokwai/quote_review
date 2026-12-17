(() => {
  "use strict";

  const byId = (id) => document.getElementById(id);
  const data = JSON.parse(byId("stock-lookup-data").textContent);
  const historySource = byId("stock-limit-history-data");
  const history = historySource ? JSON.parse(historySource.textContent) : {dates: [], stocks: {}};
  const review = JSON.parse(byId("embedded-data").textContent);
  const events = new Map();
  for (const event of review.events) {
    const key = event.date + "|" + event.symbol;
    if (!events.has(key)) events.set(key, []);
    events.get(key).push(event);
  }
  const reviewDate = byId("review-date");
  const dateSelect = byId("lookup-date");
  const filterInput = byId("lookup-filter");
  const industrySelect = byId("lookup-industry");
  const limitSelect = byId("lookup-limit");
  const listRows = byId("lookup-list-rows");
  const sortHeader = byId("lookup-list-sort");
  const profile = byId("lookup-profile");
  const historySummary = byId("lookup-limit-summary");
  const number = new Intl.NumberFormat("zh-CN", {maximumFractionDigits: 2, signDisplay: "exceptZero"});
  const count = new Intl.NumberFormat("zh-CN");
  const universe = Object.entries(data.stocks).sort(([a], [b]) => a.localeCompare(b));
  const searchText = Object.fromEntries(universe.map(([code, stock]) =>
    [code, [code, stock.name, stock.fullName, stock.initials].join(" ").toLowerCase()]));
  const pageSize = 15;
  const historyPageSize = 8;
  const historyPeriods = [1, 3, 5];
  const historyDatePositions = new Map(history.dates.map((date, index) => [date, index]));
  const historyCategories = {
    up: "收盘涨停", "up-failed": "涨停炸板",
    down: "收盘跌停", "down-failed": "跌停炸板",
  };
  const sortableFields = {return: 1, amount: 3, cap: 4};
  let selected = "";
  let day = "";
  let page = 0;
  let historyPage = 0;
  let historyFilter = "";
  let scopedHistory = [];
  let historyEvents = [];
  let historyEmpty = "";
  let sortField = "symbol";
  let ascending = true;

  function append(parent, tag, content) {
    const node = document.createElement(tag);
    node.textContent = content;
    parent.append(node);
    return node;
  }

  const getEvents = (date, symbol) => events.get(date + "|" + symbol) || [];
  const meetsLimit = (touched, criterion) => {
    if (!criterion) return true;
    if (criterion === "regular") return touched.length === 0;
    if (criterion.startsWith("sealed-")) {
      return touched.some((event) => event.sealed && event.direction === criterion.slice(7));
    }
    return touched.some((event) => event.direction === criterion);
  };

  function renderIndustries() {
    const selectedIndustry = industrySelect.value;
    const allIndustries = [...new Set(Object.values(data.days[day] || {}).map((quote) => quote[5]).filter(Boolean))]
      .sort((a, b) => a.localeCompare(b, "zh-CN"));
    industrySelect.replaceChildren();
    append(industrySelect, "option", "全部行业").value = "";
    for (const industry of allIndustries) append(industrySelect, "option", industry).value = industry;
    industrySelect.value = allIndustries.includes(selectedIndustry) ? selectedIndustry : "";
  }

  function matchingStocks() {
    const query = filterInput.value.trim().toLowerCase();
    const industry = industrySelect.value;
    const criterion = limitSelect.value;
    return Object.entries(data.days[day] || {})
      .filter(([symbol, quote]) => searchText[symbol]?.includes(query) && (!industry || industry === quote[5]) &&
        meetsLimit(getEvents(day, symbol), criterion))
      .sort(([a, left], [b, right]) => {
        if (sortField === "symbol") return (ascending ? 1 : -1) * a.localeCompare(b);
        const index = sortableFields[sortField];
        const x = left[index], y = right[index];
        if (!Number.isFinite(x)) return Number.isFinite(y) ? 1 : a.localeCompare(b);
        if (!Number.isFinite(y)) return -1;
        return (ascending ? x - y : y - x) || a.localeCompare(b);
      });
  }

  function signedValue(target, value) {
    target.textContent = Number.isFinite(value) ? number.format(value) + "%" : "—";
    target.dataset.sign = value > 0 ? "up" : value < 0 ? "down" : "";
  }

  function renderList({focusSelected = false} = {}) {
    const matches = matchingStocks();
    const pageCount = Math.ceil(matches.length / pageSize);
    if (focusSelected) {
      const index = matches.findIndex(([symbol]) => symbol === selected);
      if (index >= 0) page = Math.floor(index / pageSize);
    }
    page = Math.min(page, Math.max(0, pageCount - 1));
    byId("lookup-page-info").textContent = "共 " + count.format(matches.length) + " 只 · 第 " +
      (pageCount ? page + 1 : 0) + " / " + pageCount + " 页";
    byId("lookup-prev").disabled = page < 1;
    byId("lookup-next").disabled = page + 1 >= pageCount;
    sortHeader.querySelectorAll("[data-sort]").forEach((button) => {
      if (button.dataset.sort === sortField) {
        button.parentElement.setAttribute("aria-sort", ascending ? "ascending" : "descending");
      } else {
        button.parentElement.removeAttribute("aria-sort");
      }
    });
    listRows.replaceChildren();
    if (!matches.length) {
      const empty = listRows.insertRow().insertCell();
      empty.colSpan = 6;
      empty.textContent = "没有符合条件的股票";
      return;
    }
    for (const [symbol, quote] of matches.slice(page * pageSize, (page + 1) * pageSize)) {
      const row = listRows.insertRow();
      const button = append(row.insertCell(), "button", data.stocks[symbol].name);
      button.type = "button";
      button.dataset.symbol = symbol;
      button.setAttribute("aria-pressed", String(symbol === selected));
      if (symbol === selected) row.classList.add("is-selected");
      append(button, "small", symbol).className = "security-code";
      row.insertCell().textContent = quote[5] || "—";
      row.insertCell().textContent = window.SealOrders.compact(quote[0], "元");
      signedValue(row.insertCell(), quote[1]);
      row.insertCell().textContent = window.SealOrders.compact(quote[3], "元");
      row.insertCell().textContent = window.SealOrders.compact(quote[4], "元");
    }
  }

  function field(label, value, sign = "") {
    const group = append(byId("lookup-quote"), "div", "");
    append(group, "dt", label);
    append(group, "dd", value).dataset.sign = sign;
  }

  function previousYear(date) {
    const [year, month, numberOfDay] = date.split("-").map(Number);
    const lastDayOfMonth = new Date(Date.UTC(year - 1, month, 0)).getUTCDate();
    return new Date(Date.UTC(year - 1, month - 1, Math.min(numberOfDay, lastDayOfMonth)))
      .toISOString().slice(0, 10);
  }

  function historyCategory(direction, sealed) {
    return sealed ? direction : direction + "-failed";
  }

  function historyForwardReturn(date, returns, index) {
    const position = historyDatePositions.get(date);
    const due = history.dates[position + historyPeriods[index]];
    const value = returns?.[index];
    return due && due <= day && Number.isFinite(value) ? value : null;
  }

  function renderHistoryPage() {
    const rows = byId("lookup-history-rows");
    rows.replaceChildren();
    const totalPages = Math.ceil(historyEvents.length / historyPageSize);
    byId("lookup-history-pagination").hidden = totalPages <= 1;
    byId("lookup-history-prev").disabled = historyPage === 0;
    byId("lookup-history-next").disabled = historyPage + 1 >= totalPages;
    byId("lookup-history-page").textContent = totalPages > 1 ?
      "第 " + (historyPage + 1) + " / " + totalPages + " 页 · 共 " + count.format(historyEvents.length) + " 条" : "";

    if (!historyEvents.length) {
      const cell = rows.insertRow().insertCell();
      cell.colSpan = 7;
      cell.className = "lookup-history-empty";
      cell.textContent = historyFilter && scopedHistory.length ? "所选区间没有" + historyCategories[historyFilter] + "记录" : historyEmpty;
      return;
    }
    const start = historyPage * historyPageSize;
    for (const [date, direction, sealed, streak, returnPct, forward] of historyEvents.slice(start, start + historyPageSize)) {
      const row = rows.insertRow();
      row.insertCell().textContent = date;
      const status = row.insertCell();
      status.textContent = historyCategories[historyCategory(direction, sealed)];
      if (sealed) status.dataset.sign = direction;
      row.insertCell().textContent = sealed && Number.isInteger(streak) && streak > 0 ?
        (streak === 1 ? "首板" : streak + " 连板") : "—";
      signedValue(row.insertCell(), returnPct);
      for (const [index] of historyPeriods.entries()) {
        signedValue(row.insertCell(), historyForwardReturn(date, forward, index));
      }
    }
  }

  function renderHistorySelection() {
    historyPage = 0;
    historyEvents = historyFilter ?
      scopedHistory.filter(([, direction, sealed]) => historyCategory(direction, sealed) === historyFilter) :
      scopedHistory;
    for (const button of historySummary.querySelectorAll("button[data-history-filter]")) {
      button.setAttribute("aria-pressed", String(button.dataset.historyFilter === historyFilter));
    }
    byId("lookup-history-selection").textContent =
      (historyCategories[historyFilter] || "全部触板记录") + " · " + count.format(historyEvents.length) + " 条";
    for (const [index, period] of historyPeriods.entries()) {
      const target = byId("lookup-history-t" + period);
      let total = 0;
      let samples = 0;
      for (const [date, , , , , forward] of historyEvents) {
        const value = historyForwardReturn(date, forward, index);
        if (value === null) continue;
        total += value;
        samples += 1;
      }
      signedValue(target, samples ? total / samples : null);
      append(target, "small", count.format(samples) + " 条有效");
    }
    renderHistoryPage();
  }

  function renderHistory(stock) {
    const boundary = day ? previousYear(day) : "";
    const listed = stock.listDate || "";
    const daysInScope = history.dates.filter((date) => date > boundary && date <= day && date >= listed);
    const dateSet = new Set(daysInScope);
    scopedHistory = (history.stocks[selected] || []).filter(([date]) => dateSet.has(date))
      .sort(([dateA, directionA], [dateB, directionB]) => dateB.localeCompare(dateA) || directionB.localeCompare(directionA));
    const totals = {"up": 0, "up-failed": 0, "down": 0, "down-failed": 0};
    const longest = {up: 0, down: 0};
    for (const [, direction, sealed, streak] of scopedHistory) {
      totals[historyCategory(direction, sealed)] += 1;
      if (sealed && Number.isInteger(streak)) longest[direction] = Math.max(longest[direction], streak);
    }
    for (const [key, hits] of Object.entries(totals)) {
      byId("lookup-limit-" + key + "-count").textContent = daysInScope.length ? count.format(hits) : "—";
    }

    const coverage = [];
    if (daysInScope.length) {
      coverage.push("覆盖 " + daysInScope[0] + " 至 " + daysInScope.at(-1) + " · " + count.format(daysInScope.length) + " 个市场交易日");
      if (listed > boundary) coverage.push("上市以来");
      if (daysInScope.at(-1) < day) coverage.push("所选截至日暂无历史数据");
      if (history.dates[0] > boundary && history.dates[0] > listed) coverage.push("窗口起始段暂无覆盖");
      coverage.push("按证券代码衔接更名前后行情，采用各交易日实际涨跌停价");
    } else {
      coverage.push(listed > day && day ? "所选截至日早于上市日期" : "所选区间暂无涨跌停历史数据");
    }
    const maxStreak = byId("lookup-history-streak");
    maxStreak.hidden = longest.up === 0 && longest.down === 0;
    maxStreak.textContent = [
      longest.up ? "最高连涨停 " + longest.up + " 板" : "",
      longest.down ? "最高连跌停 " + longest.down + " 板" : "",
    ].filter(Boolean).join(" · ");
    byId("lookup-period").textContent = coverage.join(" · ");
    historyEmpty = daysInScope.length ? "已覆盖区间内无涨跌停触板记录" : coverage[0];
    renderHistorySelection();
  }

  function renderProfile() {
    const stock = data.stocks[selected];
    profile.hidden = !stock;
    byId("lookup-detail-empty").hidden = Boolean(stock);
    if (!stock) return;
    byId("lookup-name").textContent = stock.name + " " + selected;
    const quote = data.days[day]?.[selected];
    const [close, dailyReturn, volume, amount, cap, industry, concepts] = quote || [];
    const market = selected.endsWith(".SH") ? "上交所主板" : "深交所主板";
    byId("lookup-basic").textContent = [day, market, stock.listDate ? "上市 " + stock.listDate : "",
      industry ? "申万一级 " + industry : "", quote ? "" : "暂无该股当日行情"].filter(Boolean).join(" · ");
    byId("lookup-quote").replaceChildren();
    field("收盘价", window.SealOrders.compact(close, "元"));
    field("涨跌幅", Number.isFinite(dailyReturn) ? number.format(dailyReturn) + "%" : "—",
      dailyReturn > 0 ? "up" : dailyReturn < 0 ? "down" : "");
    field("成交量", window.SealOrders.compact(volume, "股"));
    field("成交额", window.SealOrders.compact(amount, "元"));
    field("总市值", window.SealOrders.compact(cap, "元"));

    const tags = byId("lookup-concepts");
    tags.replaceChildren();
    append(tags, "span", "财联社概念");
    const names = (concepts || []).map((code) => data.concepts[code]).filter(Boolean);
    for (const name of names.length ? names : ["—"]) append(tags, "span", name);
    const touched = getEvents(day, selected);
    byId("lookup-events").hidden = !touched.length;
    const eventRows = byId("lookup-event-rows");
    eventRows.replaceChildren();
    for (const event of touched) {
      const direction = event.direction === "up" ? "涨停" : "跌停";
      const type = window.QuoteReviewData.patterns[event.pattern === "unknown" ? "natural" : event.pattern];
      const board = (event.sealed ? event.streak : event.attempt_streak) || event.height;
      const title = [direction, type, board ? (event.sealed ? board + " 板" : "尝试 " + board + " 板") : "",
        event.firstSealTime ? "首次封板 " + event.firstSealTime : ""].filter(Boolean);
      append(eventRows, "p", title.join(" · "));
      const values = window.SealOrders.stats(window.SealOrders.get(day, selected, event.direction), amount);
      append(eventRows, "p", ["封单量", "封单额", "最大封单额", "封单额／成交额"]
        .map((label, index) => label + " " + values[index]).join(" · ")).className = "panel-subtitle";
    }
    renderHistory(stock);
  }

  byId("lookup-open-similarity").addEventListener("click", () => {
    if (selected) document.dispatchEvent(new CustomEvent("quote-review:open-similarity", {
      detail: { symbol: selected, date: day }
    }));
  });
  byId("lookup-open-driver").addEventListener("click", () => {
    if (selected) document.dispatchEvent(new CustomEvent("quote-review:open-driver", {
      detail: { symbol: selected, date: day }
    }));
  });

  for (const date of data.dates.slice().reverse()) append(dateSelect, "option", date).value = date;
  const combo = window.RelationsCombobox.attach({
    input: byId("lookup-symbol"),
    items: universe.map(([code, stock]) => ({
      code, name: [stock.name, stock.initials].filter(Boolean).join(" "), label: code + " " + stock.name
    })),
    onSelect(code) {
      selectStock(code, true);
    },
  });

  function selectStock(symbol, clearFilters = false) {
    if (!data.stocks[symbol]) return;
    selected = symbol;
    if (clearFilters) {
      filterInput.value = "";
      industrySelect.value = "";
      limitSelect.value = "";
    }
    combo.setSelected(symbol);
    renderList({focusSelected: clearFilters});
    renderProfile();
    if (window.matchMedia("(max-width: 1260px)").matches) {
      byId("lookup-name").focus();
    }
  }

  function changeDate(date) {
    day = date;
    if (day && !Array.from(dateSelect.options).some((option) => option.value === day)) {
      append(dateSelect, "option", day).value = day;
    }
    dateSelect.value = day;
    byId("lookup-status").textContent = [day, "沪深主板 A 股"].filter(Boolean).join(" · ");
    page = 0;
    renderIndustries();
    renderList();
    renderProfile();
  }

  function followDate() {
    const date = reviewDate.value || data.dates.at(-1) || "";
    if (date !== day) changeDate(date);
  }

  function selectDate(date) {
    if (Array.from(reviewDate.options).some((option) => option.value === date)) {
      if (reviewDate.value !== date) {
        reviewDate.value = date;
        reviewDate.dispatchEvent(new Event("change"));
      }
    }
    if (date !== day) changeDate(date);
  }

  function resetPage() {
    page = 0;
    renderList();
  }

  reviewDate.addEventListener("change", followDate);
  document.addEventListener("review-date-updated", followDate);
  dateSelect.addEventListener("change", () => selectDate(dateSelect.value));
  filterInput.addEventListener("input", resetPage);
  industrySelect.addEventListener("change", resetPage);
  limitSelect.addEventListener("change", resetPage);
  sortHeader.addEventListener("click", (event) => {
    const button = event.target.closest("button[data-sort]");
    if (!button) return;
    ascending = sortField === button.dataset.sort ? !ascending : button.dataset.sort === "symbol";
    sortField = button.dataset.sort;
    resetPage();
  });
  listRows.addEventListener("click", (event) => {
    const symbol = event.target.closest("button[data-symbol]")?.dataset.symbol;
    if (symbol) selectStock(symbol);
  });
  byId("lookup-prev").addEventListener("click", () => {
    page = Math.max(0, page - 1);
    renderList();
  });
  byId("lookup-next").addEventListener("click", () => {
    page += 1;
    renderList();
  });
  historySummary.addEventListener("click", (event) => {
    const category = event.target.closest("button[data-history-filter]")?.dataset.historyFilter;
    if (!category) return;
    historyFilter = historyFilter === category ? "" : category;
    renderHistorySelection();
  });
  byId("lookup-history-prev").addEventListener("click", () => {
    if (historyPage === 0) return;
    historyPage -= 1;
    renderHistoryPage();
  });
  byId("lookup-history-next").addEventListener("click", () => {
    if ((historyPage + 1) * historyPageSize >= historyEvents.length) return;
    historyPage += 1;
    renderHistoryPage();
  });
  document.addEventListener("quote-review:open-stock", (event) => {
    const {symbol, date} = event.detail || {};
    if (!data.stocks[symbol]) return;
    window.location.hash = "stock-lookup";
    if (date) selectDate(date);
    selectStock(symbol, true);
  });
  followDate();
})();
