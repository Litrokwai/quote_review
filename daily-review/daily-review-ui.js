(() => {
  "use strict";

  const { parseCsv, mergeEvents, summarize, groups, patterns, tagLabels } = window.QuoteReviewData;
  const byId = (id) => document.getElementById(id);
  const embedded = JSON.parse(byId("embedded-data").textContent);
  const dateSelect = byId("review-date");
  const previousDate = byId("previous-date");
  const nextDate = byId("next-date");
  const trendChart = byId("trend-chart");
  const patternRows = byId("pattern-rows");
  const boardGroup = byId("board-group");
  const patternFilter = byId("pattern-filter");
  const stockFilter = byId("stock-filter");
  const detailRows = byId("detail-rows");
  byId("daily-seal-note").textContent = window.SealOrders.note;
  const pagePrevious = byId("page-previous");
  const pageNext = byId("page-next");
  const csvInput = byId("load-csv");
  const importStatus = byId("import-status");
  const directionButtons = { up: byId("direction-up"), down: byId("direction-down") };
  const countFormat = new Intl.NumberFormat("zh-CN");
  const compactMarketFormat = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 2 });
  const eventCloseFormat = new Intl.NumberFormat("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 4 });
  const rateFormat = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 1 });
  const moveFormat = new Intl.NumberFormat("zh-CN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
    signDisplay: "exceptZero"
  });
  const storageKey = "quote-review.daily-imports.v1";
  const pageSize = 12;
  const state = { day: "", direction: "up", group: "all", pattern: "all", query: "", page: 0 };
  let imported = [];
  let eventsByDate = new Map();
  let dates = [];
  let nextThrough = embedded.nextThrough || "";
  let activeTrendButton;

  function append(parent, tag, value, className) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    element.textContent = value;
    parent.appendChild(element);
    return element;
  }

  function showMove(element, value) {
    element.textContent = Number.isFinite(value) ? moveFormat.format(value) + "%" : "—";
    if (value > 0) element.classList.add("move-up");
    if (value < 0) element.classList.add("move-down");
  }

  function showImportStatus(message, status) {
    importStatus.textContent = message;
    importStatus.dataset.state = status;
  }

  function knownNextQuote(event) {
    return event.nextStatus === "quote" ||
      [event.nextOpen, event.nextHigh, event.nextLow, event.nextClose].some(Number.isFinite) ||
      typeof event.nextTouched === "boolean" || typeof event.nextSealed === "boolean";
  }

  function indexEvents() {
    const grouped = new Map((embedded.dates || []).map((day) => [day, []]));
    nextThrough = embedded.nextThrough || "";
    for (const event of mergeEvents(embedded.events, imported)) {
      if (!grouped.has(event.date)) grouped.set(event.date, []);
      grouped.get(event.date).push(event);
      if (event.nextDate > nextThrough && knownNextQuote(event)) nextThrough = event.nextDate;
    }
    eventsByDate = grouped;
    dates = Array.from(grouped.keys()).sort();
  }

  function loadStoredImports() {
    try {
      const stored = window.localStorage.getItem(storageKey);
      if (!stored) return;
      const records = JSON.parse(stored);
      if (!Array.isArray(records) || !records.every((event) =>
        event && event.date && event.symbol && event.direction && Array.isArray(event.tags)
      )) {
        throw new Error("本地记录格式异常");
      }
      imported = records;
      if (records.length) showImportStatus("已载入本浏览器保存的 " + countFormat.format(records.length) + " 条补录记录。", "ready");
    } catch {
      showImportStatus("本地补录记录暂不可读取。", "warning");
    }
  }

  function addOptions(select, options) {
    select.replaceChildren();
    for (const [value, label] of options) {
      append(select, "option", label).value = value;
    }
  }

  function updateDateOptions() {
    const dateOptions = dates.slice().reverse().map((day) => [day, day]);
    addOptions(dateSelect, dateOptions.length ? dateOptions : [["", "暂无记录"]]);
    dateSelect.disabled = !dates.length;
  }

  function sessionFollowup(events) {
    if (!events.length) return { label: "暂无事件", detail: "", status: "empty" };
    const nextDays = new Set(events.map((event) => event.nextDate).filter(Boolean));
    const day = nextDays.size === 1 ? nextDays.values().next().value : "";
    const prefix = "T+1" + (day ? " " + day : "");
    const quoted = events.filter(knownNextQuote).length;
    const noQuote = events.filter((event) => event.nextStatus === "no_quote").length;
    const pending = events.length - quoted - noQuote;
    if (quoted === events.length) {
      return { label: prefix + " 已回填", detail: "次日行情 " + countFormat.format(quoted) + " 条", status: "ready" };
    }
    if (quoted || noQuote) {
      const detail = ["次日行情 " + countFormat.format(quoted) + " 条"];
      if (noQuote) detail.push("无行情 " + countFormat.format(noQuote) + " 条");
      if (pending) detail.push("待回填 " + countFormat.format(pending) + " 条");
      const label = pending ? " 部分已核对" : " 已核对";
      return { label: prefix + label, detail: detail.join(" · "), status: pending ? "partial" : "ready" };
    }
    return { label: prefix + " 待回填", detail: "次日行情待回填", status: "pending" };
  }

  function updateMetrics(events, direction) {
    const subset = events.filter((event) => event.direction === direction);
    const stats = summarize(subset);
    const highest = subset.reduce((height, event) => event.sealed ? Math.max(height, event.height) : height, 0);
    const observations = "触板 " + countFormat.format(stats.count) + " 条";
    byId(direction + "-sealed").textContent = countFormat.format(stats.sealedCount);
    byId(direction + "-failed").textContent = countFormat.format(stats.failedCount);
    byId(direction + "-sealed-detail").textContent = observations + (highest > 1 ? " · 最高 " + highest + " 连板" : "");
    byId(direction + "-failed-detail").textContent = stats.count ?
      "占触板 " + rateFormat.format(stats.failedCount / stats.count * 100) + "%" : observations;
  }

  function renderTrend(selectedIndex) {
    const start = Math.max(0, Math.min(selectedIndex - 5, dates.length - 12));
    const windowDates = dates.slice(start, start + 12);
    const series = windowDates.map((day) => {
      const counts = { up: 0, down: 0 };
      for (const event of eventsByDate.get(day)) {
        if (event.sealed) counts[event.direction] += 1;
      }
      return { day, ...counts };
    });
    const maxCount = series.reduce((highest, point) => Math.max(highest, point.up, point.down), 1);
    const tickStep = Math.max(1, maxCount > 30 ? Math.ceil(maxCount / 30) * 10 : Math.ceil(maxCount / 3));
    const axisMax = tickStep * 3;
    const scale = byId("trend-scale");
    scale.replaceChildren();
    for (let tick = axisMax; tick >= 0; tick -= tickStep) {
      append(scale, "span", countFormat.format(tick));
    }
    trendChart.replaceChildren();
    activeTrendButton = null;
    for (const { day, up, down } of series) {
      const selected = day === state.day;
      const button = append(trendChart, "button", "", selected ? "trend-day is-active" : "trend-day");
      const label = day + "，涨停封板 " + countFormat.format(up) + " 条，跌停封板 " + countFormat.format(down) + " 条";
      button.type = "button";
      button.title = label;
      button.dataset.day = day;
      button.setAttribute("aria-label", label);
      button.setAttribute("aria-pressed", String(selected));
      const pair = append(button, "span", "", "trend-pair");
      pair.setAttribute("aria-hidden", "true");
      append(pair, "span", "", "trend-bar up").style.height = up / axisMax * 100 + "%";
      append(pair, "span", "", "trend-bar down").style.height = down / axisMax * 100 + "%";
      append(button, "span", day.slice(5), "trend-label");
      if (selected) activeTrendButton = button;
    }
    byId("trend-note").textContent = series.length ?
      windowDates[0].slice(5) + " 至 " + windowDates[windowDates.length - 1].slice(5) + " · 收盘封板数" :
      "暂无可展示的日期";
  }

  function directionEvents() {
    return (eventsByDate.get(state.day) || []).filter((event) => event.direction === state.direction);
  }

  function renderPatterns(events) {
    const totals = summarize(events);
    for (const [direction, button] of Object.entries(directionButtons)) {
      const selected = direction === state.direction;
      button.setAttribute("aria-pressed", String(selected));
      button.classList.toggle("is-active", selected);
    }
    patternRows.replaceChildren();
    for (const [pattern, label] of Object.entries(patterns)) {
      const stats = summarize(events.filter((event) => event.pattern === pattern));
      const row = patternRows.insertRow();
      const heading = append(row, "th", "");
      heading.scope = "row";
      const button = append(heading, "button", label, "pattern-button");
      button.type = "button";
      button.dataset.pattern = pattern;
      button.setAttribute("aria-controls", "detail-rows");
      button.setAttribute("aria-pressed", String(state.pattern === pattern));
      button.disabled = !stats.count;
      const countCell = row.insertCell();
      const count = append(countCell, "span", countFormat.format(stats.count), "pattern-count");
      if (totals.count) {
        const track = append(count, "span", "", "pattern-track");
        track.setAttribute("aria-hidden", "true");
        append(track, "span", "", "pattern-fill").style.width = (stats.count / totals.count * 100) + "%";
      }
      const medianCell = row.insertCell();
      showMove(append(medianCell, "span", ""), stats.medianClose);
      append(medianCell, "span", "n=" + countFormat.format(stats.closeValid), "metric-sample");
      const sealCell = row.insertCell();
      const seal = stats.nextSeal;
      append(sealCell, "span", seal.valid ? rateFormat.format(seal.pct) + "%" : "—");
      append(sealCell, "span", countFormat.format(seal.hits) + "/" + countFormat.format(seal.valid), "metric-sample");
    }
    const inferredNaturalCount = events.filter((event) => event.naturalByRule).length;
    byId("coverage-note").textContent = inferredNaturalCount ?
      "自然板含 " + countFormat.format(inferredNaturalCount) + " 条缺少开板证据的封板事件。" : "";
  }

  function matchesFilters(event) {
    if (state.pattern !== "all" && event.pattern !== state.pattern) return false;
    if (state.query && !event.symbol.toLowerCase().includes(state.query) &&
        !(event.name || "").toLowerCase().includes(state.query)) return false;
    if (state.group === "first") return event.height === 1;
    if (state.group === "streak") return event.height > 1;
    return state.group === "all" || event.tags.includes(state.group);
  }

  function stockFollowup(event) {
    if (event.nextSealed === true) return "同向封板";
    if (event.nextTouched === true) return "同向触板";
    if (event.nextTouched === false) return "未同向触板";
    if (event.nextStatus === "no_quote") return "无行情";
    if (knownNextQuote(event)) return "—";
    return "待回填";
  }

  function showMarketNumber(element, value, unit, edge = "") {
    element.className = "num market-number " + edge;
    if (!Number.isFinite(value)) {
      element.textContent = "—";
      element.classList.add("missing-value");
      return;
    }
    if (unit === "收盘价") {
      element.textContent = eventCloseFormat.format(value);
      return;
    }
    const scale = value >= 100000000 ? 100000000 : value >= 10000 ? 10000 : 1;
    const prefix = scale === 100000000 ? "亿" : scale === 10000 ? "万" : "";
    element.textContent = compactMarketFormat.format(value / scale) + prefix + unit;
    element.title = compactMarketFormat.format(value) + " " + unit;
  }

  function detailRow(event) {
    const row = detailRows.insertRow();
    const security = row.insertCell();
    const stockLink = append(security, "button", "", "review-stock-link");
    stockLink.type = "button";
    if (event.name) append(stockLink, "span", event.name, "security-name");
    append(stockLink, "span", event.symbol, "security-code");
    stockLink.addEventListener("click", () => document.dispatchEvent(new CustomEvent("quote-review:open-stock", {
      detail: {symbol: event.symbol, date: event.date},
    })));
    const industryCell = row.insertCell();
    industryCell.className = event.industry ? "industry-cell" : "industry-cell missing-value";
    industryCell.textContent = event.industry || "—";
    const patternCell = row.insertCell();
    append(patternCell, "span", patterns[event.pattern], "pattern-badge pattern-" + event.pattern);
    const groupCell = row.insertCell();
    const height = event.height === 1 ? (event.sealed ? "首板" : "冲首板") :
      event.sealed ? event.height + " 连板" : "冲 " + event.height + " 板";
    append(groupCell, "span", height, "board-label");
    const tags = event.tags.map((tag) => tagLabels[tag]).filter(Boolean).join("／");
    if (tags) append(groupCell, "span", tags + (event.sealed ? "" : " 尝试"), "board-tags");
    const timeCell = row.insertCell();
    timeCell.className = event.firstSealTime ? "seal-time" : "seal-time missing-value";
    if (event.firstSealTime) {
      append(timeCell, "time", event.firstSealTime).dateTime = event.firstSealTime;
    } else {
      timeCell.textContent = "—";
    }
    showMarketNumber(row.insertCell(), event.close, "收盘价", "market-edge");
    showMarketNumber(row.insertCell(), event.volume, "股");
    showMarketNumber(row.insertCell(), event.amount, "元");
    showMarketNumber(row.insertCell(), event.marketCap, "元");
    window.SealOrders.appendCells(row, window.SealOrders.get(event.date, event.symbol, event.direction), event.amount);
    for (const [index, value] of [event.nextOpen, event.nextHigh, event.nextLow, event.nextClose].entries()) {
      const moveCell = row.insertCell();
      moveCell.className = index === 0 ? "num forward-edge" : "num";
      showMove(moveCell, value);
    }
    append(row.insertCell(), "span", stockFollowup(event), "follow-status");
  }

  function renderDetails(events = directionEvents()) {
    const filtered = events.filter(matchesFilters);
    filtered.sort((left, right) => Number(right.sealed) - Number(left.sealed) ||
      right.height - left.height || left.symbol.localeCompare(right.symbol));
    const pageCount = Math.ceil(filtered.length / pageSize);
    state.page = Math.min(state.page, Math.max(0, pageCount - 1));
    boardGroup.value = state.group;
    patternFilter.value = state.pattern;
    for (const button of patternRows.querySelectorAll("[data-pattern]")) {
      button.setAttribute("aria-pressed", String(state.pattern === button.dataset.pattern));
    }
    detailRows.replaceChildren();
    if (filtered.length) {
      const start = state.page * pageSize;
      for (const event of filtered.slice(start, start + pageSize)) detailRow(event);
    } else {
      const cell = detailRows.insertRow().insertCell();
      cell.className = "empty-cell";
      cell.colSpan = 18;
      cell.textContent = state.day ? "当前筛选条件下暂无事件。" : "暂无可查看的复盘记录。";
    }
    const followup = sessionFollowup(filtered);
    const note = [state.day, countFormat.format(filtered.length) + " 条事件", followup.detail];
    byId("detail-note").textContent = note.filter(Boolean).join(" · ");
    byId("page-info").textContent = pageCount ? "第 " + (state.page + 1) + " / " + pageCount + " 页" : "0 / 0 页";
    pagePrevious.disabled = state.page === 0;
    pageNext.disabled = state.page >= pageCount - 1;
  }

  function renderSession() {
    const index = dates.indexOf(state.day);
    dateSelect.value = state.day;
    previousDate.disabled = index <= 0;
    nextDate.disabled = index < 0 || index >= dates.length - 1;
    byId("selected-date").textContent = state.day || "暂无记录";
    const events = eventsByDate.get(state.day) || [];
    const followup = sessionFollowup(events);
    const badge = byId("session-status");
    badge.textContent = followup.label;
    badge.dataset.state = followup.status;
    const coverage = dates.length ? dates[0] + " 至 " + dates[dates.length - 1] + " · " + dates.length + " 个记录日" : "暂无事件覆盖";
    byId("data-range").textContent = coverage + (nextThrough ? " · 次日行情截至 " + nextThrough : "");
    updateMetrics(events, "up");
    updateMetrics(events, "down");
    window.MarketFeedback.render(state.day);
    renderTrend(index);
    const subset = directionEvents();
    renderPatterns(subset);
    renderDetails(subset);
    document.dispatchEvent(new Event("review-date-updated"));
  }

  function selectDate(day, focusChart = false) {
    if (!eventsByDate.has(day)) return;
    state.day = day;
    state.page = 0;
    renderSession();
    if (focusChart && activeTrendButton) activeTrendButton.focus();
  }

  async function importCsv() {
    const file = csvInput.files[0];
    if (!file) return;
    csvInput.disabled = true;
    showImportStatus("正在读取 " + file.name, "loading");
    try {
      const incoming = parseCsv(await file.text());
      const oldLatest = dates[dates.length - 1];
      imported = mergeEvents(imported, incoming);
      indexEvents();
      updateDateOptions();
      if (state.day === oldLatest || !eventsByDate.has(state.day)) {
        state.day = dates[dates.length - 1] || "";
      }
      state.page = 0;
      renderSession();
      const message = "已导入 " + countFormat.format(incoming.length) + " 条记录";
      try {
        window.localStorage.setItem(storageKey, JSON.stringify(imported));
        showImportStatus(message + "，已保存到此浏览器。", "ready");
      } catch {
        showImportStatus(message + "，本次打开期间有效。", "warning");
      }
    } catch (error) {
      showImportStatus("导入失败。 " + error.message, "error");
    } finally {
      csvInput.value = "";
      csvInput.disabled = false;
    }
  }

  addOptions(boardGroup, Object.entries(groups));
  addOptions(patternFilter, [["all", "全部板型"], ...Object.entries(patterns)]);
  dateSelect.addEventListener("change", () => selectDate(dateSelect.value));
  previousDate.addEventListener("click", () => selectDate(dates[dates.indexOf(state.day) - 1]));
  nextDate.addEventListener("click", () => selectDate(dates[dates.indexOf(state.day) + 1]));
  trendChart.addEventListener("click", (event) => {
    const button = event.target.closest("[data-day]");
    if (button) selectDate(button.dataset.day, true);
  });
  for (const [direction, button] of Object.entries(directionButtons)) {
    button.addEventListener("click", () => {
      state.direction = direction;
      state.page = 0;
      const subset = directionEvents();
      renderPatterns(subset);
      renderDetails(subset);
    });
  }
  patternRows.addEventListener("click", (event) => {
    const button = event.target.closest("[data-pattern]");
    if (!button || button.disabled) return;
    state.pattern = state.pattern === button.dataset.pattern ? "all" : button.dataset.pattern;
    state.page = 0;
    renderDetails();
  });
  for (const [element, field] of [[boardGroup, "group"], [patternFilter, "pattern"]]) {
    element.addEventListener("change", () => {
      state[field] = element.value;
      state.page = 0;
      renderDetails();
    });
  }
  stockFilter.addEventListener("input", () => {
    state.query = stockFilter.value.trim().toLowerCase();
    state.page = 0;
    renderDetails();
  });
  for (const [button, step] of [[pagePrevious, -1], [pageNext, 1]]) {
    button.addEventListener("click", () => {
      state.page += step;
      renderDetails();
    });
  }
  csvInput.addEventListener("change", importCsv);

  loadStoredImports();
  indexEvents();
  updateDateOptions();
  state.day = dates[dates.length - 1] || "";
  renderSession();
})();
