(() => {
  "use strict";

  const byId = (id) => document.getElementById(id);
  const source = byId("factor-backtest-data");
  if (!source) return;
  const { dates, historyStart, holdingPeriods, securities, events } = JSON.parse(source.textContent);
  const calendarPositions = new Map(dates.map((day, index) => [day, index]));
  const historyIndex = calendarPositions.get(historyStart);
  const availableDates = dates.slice(historyIndex);
  const market = JSON.parse(byId("market-daily-returns")?.textContent || "{}");
  const shanghaiReturns = market.benchmarks?.["000001.SH"]?.returns || [];
  const indexReturnByDate = new Map((market.dates || []).map((day, index) => [day, shanghaiReturns[index]]));
  const indexPerformance = dates.map((day, start) => {
    if (!indexReturnByDate.has(day)) return [];
    return holdingPeriods.map((offset) => {
      let growth = 1;
      for (let step = 1; step <= offset; step += 1) {
        const change = indexReturnByDate.get(dates[start + step]);
        if (!Number.isFinite(change)) return null;
        growth *= 1 + change / 100;
      }
      return (growth - 1) * 100;
    });
  });
  const conceptSource = byId("limit-factor-concepts")?.textContent.trim();
  const conceptData = conceptSource ? JSON.parse(conceptSource) : {};
  const conceptNames = new Map(Object.entries(conceptData.concepts || {}));
  const tabs = byId("factor-tabs");
  const dateSelect = byId("factor-date");
  const windowSelect = byId("factor-window");
  const cohortSelect = byId("factor-cohort");
  const performanceRows = byId("factor-performance-rows");
  const performanceNote = byId("factor-performance-note");
  const rows = byId("factor-rows");
  const search = byId("factor-search");
  const conceptSelect = byId("factor-concept");
  const conceptList = byId("factor-concept-list");
  const headers = byId("factor-sort");
  const previous = byId("factor-page-previous");
  const next = byId("factor-page-next");
  const count = new Intl.NumberFormat("zh-CN");
  const collator = new Intl.Collator("zh-CN");
  const percent = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 1, style: "percent" });
  const signedMove = new Intl.NumberFormat("zh-CN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
    signDisplay: "exceptZero"
  });
  const pageSize = 12;
  const state = {
    date: availableDates.at(-1), period: windowSelect.value, query: "", concept: "", page: 0,
    sort: "seals", ascending: false, expanded: null
  };
  const byDate = new Map();
  for (const event of events) {
    if (!byDate.has(event.date)) byDate.set(event.date, []);
    byDate.get(event.date).push(event);
  }
  let stockRows = [];
  let conceptRows = new Map();
  let windowEvents = [];
  let windowDates = [];
  for (const day of availableDates.slice().reverse()) append(dateSelect, "option", day).value = day;
  dateSelect.value = state.date || "";
  dateSelect.disabled = !state.date;

  function append(parent, tag, value, className) {
    const element = document.createElement(tag);
    element.textContent = value;
    if (className) element.className = className;
    parent.appendChild(element);
    return element;
  }

  function rate(metric) {
    return metric.valid ? metric.hits / metric.valid : null;
  }

  function selectTab(selected) {
    for (const tab of tabs.querySelectorAll('[role="tab"]')) {
      const active = tab === selected;
      tab.setAttribute("aria-selected", String(active));
      tab.tabIndex = active ? 0 : -1;
      byId(tab.getAttribute("aria-controls")).hidden = !active;
    }
  }

  function compareConcepts(first, second) {
    return collator.compare(conceptNames.get(first), conceptNames.get(second)) || first.localeCompare(second);
  }

  function eventMembership(day) {
    if (conceptData.mode === "historical") return conceptData.membersByDate?.[day];
    if (conceptData.mode === "snapshot") return conceptData.members;
    return null;
  }

  function conceptCodes(membership, symbol) {
    return Array.from(new Set(membership?.[symbol] || []))
      .filter((code) => conceptNames.has(code)).sort(compareConcepts);
  }

  function conceptCounts(row) {
    return count.format(row.stocks) + " 只 · " + count.format(row.touches) + " 触板 · " +
      count.format(row.seals) + " 封板";
  }

  function renderConceptSelection() {
    conceptSelect.value = state.concept;
    for (const button of conceptList.querySelectorAll("[data-concept]")) {
      button.setAttribute("aria-pressed", String(button.dataset.concept === state.concept));
    }
    const attributed = stockRows.filter((stock) => stock.concepts.length).length;
    const coverage = count.format(attributed) + " / " + count.format(stockRows.length) + " 只有概念归属";
    const selected = conceptRows.get(state.concept) || { stocks: 0, touches: 0, seals: 0 };
    byId("factor-concept-note").textContent = state.concept ?
      conceptNames.get(state.concept) + " · " + conceptCounts(selected) + " · 个股表指标按整个窗口计算" :
      coverage + " · 同一股票可计入多个概念";
  }

  function renderConcepts(windowDates) {
    if (state.concept && !conceptRows.has(state.concept)) state.concept = "";
    const codes = Array.from(conceptRows.keys()).sort(compareConcepts);
    conceptSelect.replaceChildren();
    append(conceptSelect, "option", "全部概念").value = "";
    for (const code of codes) {
      append(conceptSelect, "option", conceptNames.get(code)).value = code;
    }
    conceptSelect.disabled = !codes.length;
    conceptList.replaceChildren();
    const ranked = Array.from(conceptRows).sort(([codeA, a], [codeB, b]) =>
      b.seals - a.seals || b.touches - a.touches || compareConcepts(codeA, codeB)
    );
    for (const [code, row] of ranked.slice(0, 6)) {
      const item = append(conceptList, "li", "");
      const button = append(item, "button", "", "control");
      button.type = "button";
      button.dataset.concept = code;
      button.setAttribute("aria-controls", "factor-rows");
      append(button, "span", conceptNames.get(code), "factor-concept-name");
      append(button, "span", conceptCounts(row), "factor-concept-counts");
    }
    let provenance = "窗口内暂无概念成分";
    if (codes.length && conceptData.mode === "historical") {
      const coveredDays = windowDates.filter((day) => eventMembership(day) != null).length;
      provenance = (conceptData.source || "历史概念板块") + " · 按触板当天的概念归属统计" +
        (coveredDays < windowDates.length ? " · 概念数据覆盖 " + coveredDays + " / " + windowDates.length + " 日" : "");
    } else if (codes.length) {
      provenance = conceptData.asOf ? "概念成分快照 " + conceptData.asOf : "概念成分快照";
    }
    byId("factor-concept-source").textContent = provenance;
    renderConceptSelection();
  }

  function ratioText(metric, label) {
    return count.format(metric.hits) + " / " + count.format(metric.valid) + (label ? " " + label : "");
  }

  function rateText(metric) {
    return metric.valid ? percent.format(rate(metric)) : "—";
  }

  function createStats() {
    return {
      touches: 0, seals: 0, firstSeals: 0, firstTouches: 0,
      nextRed: { hits: 0, valid: 0 }, nextSeal: { hits: 0, valid: 0 },
      nextPremium: { hits: 0, valid: 0 }
    };
  }

  function observeResult(metric, observed, occurred) {
    if (!observed) return;
    metric.valid += 1;
    if (occurred) metric.hits += 1;
  }

  function inSnapshot(event) {
    return Boolean(event.nextDate && event.nextDate <= state.date);
  }

  function updateStats(stats, event) {
    stats.touches += 1;
    const first = event.first && event.firstKnown !== false;
    if (first) stats.firstTouches += 1;
    if (!event.sealed) return;
    stats.seals += 1;
    if (first) stats.firstSeals += 1;
    if (!inSnapshot(event)) return;
    observeResult(stats.nextRed, Number.isFinite(event.nextClose), event.nextClose > 0);
    observeResult(stats.nextSeal, typeof event.nextSealed === "boolean", event.nextSealed);
    observeResult(stats.nextPremium, Number.isFinite(event.nextClose), event.nextClose > 5);
  }

  function renderWindow() {
    const activeIndex = calendarPositions.get(state.date);
    const available = activeIndex === undefined ? 0 : activeIndex - historyIndex + 1;
    for (const option of windowSelect.options) {
      const isFixed = option.value !== "all";
      option.disabled = isFixed && Number(option.value) > available;
      if (isFixed) option.textContent = option.value + " 个交易日" + (option.disabled ? "（数据不足）" : "");
    }
    windowSelect.value = available >= Number(state.period) ? state.period : "all";
    const days = windowSelect.value === "all" ? available : Number(windowSelect.value);
    windowDates = days ? dates.slice(activeIndex - days + 1, activeIndex + 1) : [];
    windowEvents = [];
    const stocks = new Map();
    const totals = createStats();
    conceptRows = new Map();
    for (const day of windowDates) {
      const membership = eventMembership(day);
      for (const event of byDate.get(day) || []) {
        if (!stocks.has(event.symbol)) {
          stocks.set(event.symbol, {
            symbol: event.symbol, ...createStats(), history: [],
            name: securities[event.symbol]?.name || "", industry: securities[event.symbol]?.industry || "",
            concepts: new Set()
          });
        }
        const stock = stocks.get(event.symbol);
        for (const code of conceptCodes(membership, event.symbol)) {
          if (!conceptRows.has(code)) conceptRows.set(code, { stocks: 0, touches: 0, seals: 0 });
          const concept = conceptRows.get(code);
          concept.stocks += Number(!stock.concepts.has(code));
          concept.touches += 1;
          concept.seals += Number(event.sealed);
          stock.concepts.add(code);
        }
        stock.history.push(event);
        windowEvents.push(event);
        updateStats(stock, event);
        updateStats(totals, event);
      }
    }
    stockRows = Array.from(stocks.values(), (stock) => ({
      ...stock, concepts: Array.from(stock.concepts).sort(compareConcepts)
    }));
    byId("factor-range").textContent = days ?
      windowDates[0] + " 至 " + state.date + " · " + days + " 个交易日" : "暂无行情日期";
    byId("factor-stock-count").textContent = count.format(stocks.size);
    byId("factor-stock-meta").textContent = "窗口内至少触板 1 次";
    byId("factor-touch-count").textContent = count.format(totals.touches);
    byId("factor-touch-meta").textContent = count.format(totals.seals) + " 条收盘封板";
    const seal = { hits: totals.seals, valid: totals.touches };
    byId("factor-seal-rate").textContent = rateText(seal);
    byId("factor-seal-meta").textContent = ratioText(seal, "封板／触板");
    byId("factor-next-rate").textContent = rateText(totals.nextSeal);
    byId("factor-next-meta").textContent = ratioText(totals.nextSeal, "续板／有效");
    renderConcepts(windowDates);
    renderPerformance();
    renderTable();
  }

  function cohortMatches(event) {
    const cohort = cohortSelect.value;
    if (cohort === "failed") return !event.sealed;
    if (!event.sealed) return false;
    if (cohort === "sealed") return true;
    return event.firstKnown !== false && event.first === (cohort === "first");
  }

  function renderPerformance() {
    const eventsForCohort = windowEvents.filter((event) => cohortMatches(event) &&
      (!state.concept || eventMembership(event.date)?.[event.symbol]?.includes(state.concept)));
    const activeIndex = calendarPositions.get(state.date);
    const coverage = state.concept && conceptData.mode === "historical" ?
      " · 概念覆盖 " + windowDates.filter((day) => eventMembership(day) != null).length + " / " +
        windowDates.length + " 日" : "";
    performanceNote.textContent = (state.concept ? conceptNames.get(state.concept) + " · " : "") +
      count.format(eventsForCohort.length) + " 条事件" + coverage;
    performanceRows.replaceChildren();

    for (const [column, offset] of holdingPeriods.entries()) {
      const returns = [];
      let matured = 0;
      let excessTotal = 0;
      let marketCount = 0;
      for (const event of eventsForCohort) {
        const position = calendarPositions.get(event.date);
        if (position + offset > activeIndex) continue;
        matured += 1;
        const value = event.forwardClose[column];
        if (!Number.isFinite(value)) continue;
        returns.push(value);
        const indexReturn = indexPerformance[position][column];
        if (Number.isFinite(indexReturn)) {
          excessTotal += value - indexReturn;
          marketCount += 1;
        }
      }

      const row = performanceRows.insertRow();
      append(row, "th", "T+" + offset).scope = "row";
      const samples = row.insertCell();
      samples.textContent = count.format(returns.length);
      append(samples, "small", " / " + count.format(matured) + " 到期");
      const positive = returns.filter((value) => value > 0).length;
      row.insertCell().textContent = returns.length ? percent.format(positive / returns.length) : "—";
      const average = returns.length ? returns.reduce((sum, value) => sum + value, 0) / returns.length : null;
      returns.sort((a, b) => a - b);
      const median = returns.length ?
        (returns[Math.floor((returns.length - 1) / 2)] + returns[Math.floor(returns.length / 2)]) / 2 : null;
      showPerformance(row.insertCell(), average, "%");
      showPerformance(row.insertCell(), median, "%");
      const relative = row.insertCell();
      showPerformance(relative, marketCount ? excessTotal / marketCount : null, " 个百分点");
      if (marketCount) append(relative, "small", " · " + count.format(marketCount) + " 条");
    }
  }

  function showPerformance(cell, value, unit) {
    cell.textContent = Number.isFinite(value) ? signedMove.format(value) + unit : "—";
    if (value > 0) cell.dataset.sign = "up";
    if (value < 0) cell.dataset.sign = "down";
  }

  function sortValue(stock) {
    const field = state.sort;
    if (field === "sealRate") return stock.seals / stock.touches;
    if (field === "nextRed" || field === "nextSeal") return rate(stock[field]);
    if (field === "nextPremium") return stock.nextPremium.valid ? stock.nextPremium.hits : null;
    return stock[field];
  }

  function sortCompare(left, right) {
    const a = sortValue(left);
    const b = sortValue(right);
    if (a === null && b !== null) return 1;
    if (b === null && a !== null) return -1;
    const order = typeof a === "string" ? a.localeCompare(b) : a - b;
    return (state.ascending ? order : -order) ||
      right.seals - left.seals || right.touches - left.touches || left.symbol.localeCompare(right.symbol);
  }

  function renderSortState() {
    for (const button of headers.querySelectorAll("[data-sort]")) {
      const selected = button.dataset.sort === state.sort;
      button.firstElementChild.textContent = selected ? (state.ascending ? "↑" : "↓") : "";
      if (selected) button.parentElement.setAttribute("aria-sort", state.ascending ? "ascending" : "descending");
      else button.parentElement.removeAttribute("aria-sort");
    }
  }

  function rateCell(row, metric) {
    const cell = row.insertCell();
    cell.textContent = rateText(metric);
    append(cell, "span", ratioText(metric), "factor-unit");
  }

  function renderStock(stock) {
    const row = rows.insertRow();
    const stockCell = row.insertCell();
    const button = append(stockCell, "button", "", "factor-stock-button");
    button.type = "button";
    button.dataset.symbol = stock.symbol;
    button.setAttribute("aria-expanded", String(state.expanded === stock.symbol));
    if (stock.name) append(button, "span", stock.name, "security-name");
    append(button, "span", stock.symbol, "security-code");
    if (stock.concepts.length) {
      const featured = state.concept ? [state.concept, ...stock.concepts.filter((code) => code !== state.concept)] : stock.concepts;
      const names = featured.slice(0, 2).map((code) => conceptNames.get(code)).join(" · ");
      append(button, "span", names + (featured.length > 2 ? " +" + (featured.length - 2) : ""), "factor-stock-concepts");
    }
    row.insertCell().textContent = count.format(stock.touches);
    row.insertCell().textContent = count.format(stock.seals);
    rateCell(row, { hits: stock.seals, valid: stock.touches });
    row.insertCell().textContent = stock.firstTouches ?
      ratioText({ hits: stock.firstSeals, valid: stock.firstTouches }) : "—";
    rateCell(row, stock.nextRed);
    rateCell(row, stock.nextSeal);
    const premium = row.insertCell();
    premium.textContent = stock.nextPremium.valid ? count.format(stock.nextPremium.hits) + " 日" : "—";
    append(premium, "span", count.format(stock.nextPremium.valid) + " 日有效", "factor-unit");
    if (state.expanded === stock.symbol) renderHistory(stock);
  }

  function showMove(cell, value) {
    cell.textContent = Number.isFinite(value) ? signedMove.format(value) + "%" : "—";
    if (value > 0) cell.className = "move-up";
    if (value < 0) cell.className = "move-down";
  }

  function renderHistory(stock) {
    const detail = rows.insertRow();
    detail.className = "factor-expanded";
    const cell = detail.insertCell();
    cell.colSpan = 8;
    const head = stock.name || stock.symbol;
    append(cell, "p", head + " · 窗口内触板记录" + (stock.industry ? " · " + stock.industry : ""), "factor-expanded-title");
    if (stock.concepts.length) {
      const concepts = append(cell, "div", "", "factor-expanded-concepts");
      append(concepts, "span", "概念归属", "factor-concept-counts");
      for (const code of stock.concepts) {
        const button = append(concepts, "button", conceptNames.get(code), "factor-concept-link");
        button.type = "button";
        button.dataset.concept = code;
        button.setAttribute("aria-pressed", String(code === state.concept));
      }
    }
    const table = append(cell, "table", "", "factor-event-table");
    table.setAttribute("aria-label", head + "窗口内触板记录");
    const headers = table.createTHead().insertRow();
    for (const label of ["事件日", "收盘结果", "次日", "次日开盘", "次日最高", "次日收盘", "次日封板"]) {
      append(headers, "th", label).scope = "col";
    }
    const body = table.createTBody();
    for (const event of stock.history.slice().reverse()) {
      const row = body.insertRow();
      const visible = inSnapshot(event);
      row.insertCell().textContent = event.date;
      const board = event.firstKnown === false ? "" : event.first ? "首板" : "连板";
      row.insertCell().textContent = event.sealed ? board + "封板" : "炸板";
      row.insertCell().textContent = visible ? event.nextDate : "—";
      showMove(row.insertCell(), visible ? event.nextOpen : null);
      showMove(row.insertCell(), visible ? event.nextHigh : null);
      showMove(row.insertCell(), visible ? event.nextClose : null);
      row.insertCell().textContent = visible && typeof event.nextSealed === "boolean" ?
        (event.nextSealed ? "是" : "否") : "—";
    }
  }

  function renderTable() {
    const list = stockRows.filter((stock) =>
      (!state.concept || stock.concepts.includes(state.concept)) &&
      (stock.symbol.toLowerCase().includes(state.query) || stock.name.toLowerCase().includes(state.query))
    ).sort(sortCompare);
    const pageCount = Math.ceil(list.length / pageSize);
    state.page = Math.min(state.page, Math.max(0, pageCount - 1));
    renderSortState();
    rows.replaceChildren();
    const start = state.page * pageSize;
    for (const stock of list.slice(start, start + pageSize)) renderStock(stock);
    if (!list.length) {
      const placeholder = rows.insertRow().insertCell();
      placeholder.colSpan = 8;
      placeholder.className = "empty-cell";
      placeholder.textContent = state.query || state.concept ? "暂无匹配的股票。" : "窗口内暂无触板记录。";
    }
    byId("factor-page-info").textContent = count.format(list.length) + " 只股票" +
      (pageCount ? " · 第 " + (state.page + 1) + " / " + pageCount + " 页" : "");
    previous.disabled = state.page === 0;
    next.disabled = state.page >= pageCount - 1;
  }

  function resetPage() {
    state.page = 0;
    state.expanded = null;
  }

  function chooseConcept(code) {
    state.concept = code;
    resetPage();
    renderConceptSelection();
    renderPerformance();
    renderTable();
  }

  tabs.addEventListener("click", (event) => {
    const button = event.target.closest('[role="tab"]');
    if (button) selectTab(button);
  });
  tabs.addEventListener("keydown", (event) => {
    const buttons = Array.from(tabs.querySelectorAll('[role="tab"]:not([hidden])'));
    const index = buttons.indexOf(event.target);
    if (index < 0) return;
    let selected;
    if (event.key === "ArrowLeft") selected = buttons[(index - 1 + buttons.length) % buttons.length];
    else if (event.key === "ArrowRight") selected = buttons[(index + 1) % buttons.length];
    else if (event.key === "Home") selected = buttons[0];
    else if (event.key === "End") selected = buttons[buttons.length - 1];
    if (!selected) return;
    event.preventDefault();
    selected.click();
    selected.focus();
  });

  dateSelect.addEventListener("change", () => {
    state.date = dateSelect.value;
    resetPage();
    renderWindow();
  });
  windowSelect.addEventListener("change", () => {
    state.period = windowSelect.value;
    resetPage();
    renderWindow();
  });
  cohortSelect.addEventListener("change", renderPerformance);
  search.addEventListener("input", () => {
    state.query = search.value.trim().toLowerCase();
    resetPage();
    renderTable();
  });
  conceptSelect.addEventListener("change", () => chooseConcept(conceptSelect.value));
  conceptList.addEventListener("click", (event) => {
    const button = event.target.closest("[data-concept]");
    if (!button) return;
    const code = button.dataset.concept;
    chooseConcept(code === state.concept ? "" : code);
  });
  headers.addEventListener("click", (event) => {
    const button = event.target.closest("[data-sort]");
    if (!button) return;
    const field = button.dataset.sort;
    state.ascending = field === state.sort ? !state.ascending : field === "symbol";
    state.sort = field;
    resetPage();
    renderTable();
  });
  rows.addEventListener("click", (event) => {
    const concept = event.target.closest("[data-concept]");
    if (concept) {
      const code = concept.dataset.concept;
      chooseConcept(code === state.concept ? "" : code);
      conceptSelect.focus();
      return;
    }
    const button = event.target.closest("[data-symbol]");
    if (!button) return;
    const symbol = button.dataset.symbol;
    state.expanded = state.expanded === symbol ? null : symbol;
    renderTable();
    const replacement = Array.from(rows.querySelectorAll("[data-symbol]")).find((node) => node.dataset.symbol === symbol);
    if (replacement) replacement.focus();
  });
  for (const [button, change] of [[previous, -1], [next, 1]]) {
    button.addEventListener("click", () => {
      state.page += change;
      state.expanded = null;
      renderTable();
    });
  }
  const initialTab = tabs.querySelector('[role="tab"][aria-selected="true"]') || tabs.querySelector('[role="tab"]');
  if (initialTab) selectTab(initialTab);
  renderWindow();
})();
