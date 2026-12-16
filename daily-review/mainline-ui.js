(() => {
  "use strict";

  const root = document.getElementById("factor-mainline-panel");
  const analytics = window.MainlineAnalytics;
  if (!root || !analytics) return;
  const byId = (name) => document.getElementById("mainline-" + name);
  const read = (id) => {
    const source = document.getElementById(id)?.textContent.trim();
    return source ? JSON.parse(source) : null;
  };
  const inputs = [
    read("mainline-stocks-data"), read("limit-factor-data"),
    read("limit-factor-concepts"), read("concept-daily-returns")
  ];
  const [stockData, factorData] = inputs;
  const eligibleMembers = read("mainline-eligible-members");
  const dailyReview = read("embedded-data");
  const eventByStockDay = new Map(dailyReview.events.filter((event) => event.direction === "up")
    .map((event) => [event.date + "|" + event.symbol, event]));
  byId("seal-note").textContent = "封单列取该股在本概念窗口内最近一次收盘封板日。 " + window.SealOrders.note;
  const capFormat = new Intl.NumberFormat("zh-CN", {maximumFractionDigits: 1});
  const dateSelect = byId("date");
  const windowSelect = byId("window");
  const themeSearch = byId("theme-search");
  const minimumSelect = byId("minimum");
  const themeRows = byId("theme-rows");
  const memberRows = byId("member-rows");
  const themeSortHeader = byId("theme-sort");
  const sortHeader = byId("member-sort");
  const peerSelect = byId("peer");
  const canvas = byId("chart");
  const int = new Intl.NumberFormat("zh-CN");
  const coefficient = new Intl.NumberFormat("zh-CN", { minimumFractionDigits: 3, maximumFractionDigits: 3 });
  const percent = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 1, signDisplay: "exceptZero" });
  const share = new Intl.NumberFormat("zh-CN", { style: "percent", maximumFractionDigits: 2 });
  const dates = inputs.every(Boolean) ? (factorData.reviewDates || []).filter((day) =>
    !stockData.dates || stockData.dates.includes(day)
  ) : [];
  const state = {
    day: dates[dates.length - 1] || "", window: 10, query: "", theme: "", stock: "", peer: "",
    minimum: Number(minimumSelect.value), themeSort: "coverageRate", themeAscending: false,
    themePage: 0, memberPage: 0, sort: "sealCount", ascending: false
  };
  const pageSize = 8;
  let scope;
  let theme;
  let roles;
  let stock;
  let peers = [];
  let pair;

  function append(parent, tag, value, className) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    node.textContent = value;
    parent.appendChild(node);
    return node;
  }

  function formatCoefficient(value) {
    return Number.isFinite(value) ? coefficient.format(value === 0 ? 0 : value) : "—";
  }

  function pageContext(kind, total) {
    const key = kind + "Page";
    const pages = Math.ceil(total / pageSize);
    const unit = kind === "theme" ? " 个概念" : " 只股票";
    state[key] = Math.min(state[key], Math.max(0, pages - 1));
    byId(kind + "-page").textContent = int.format(total) + unit +
      (pages > 1 ? " · 第 " + (state[key] + 1) + " / " + pages + " 页" : "");
    byId(kind + "-previous").disabled = state[key] <= 0;
    byId(kind + "-next").disabled = state[key] >= pages - 1;
    return state[key] * pageSize;
  }

  function emptyRow(body, text) {
    const cell = body.insertRow().insertCell();
    cell.colSpan = body === memberRows ? 10 : 5;
    cell.className = "empty-cell";
    cell.textContent = text;
  }

  function selectRow(button, pressed) {
    button.setAttribute("aria-pressed", String(pressed));
    button.closest("tr").classList.toggle("is-selected", pressed);
  }

  function numericOrder(a, b, ascending) {
    if (!Number.isFinite(a)) return Number.isFinite(b) ? 1 : 0;
    if (!Number.isFinite(b)) return -1;
    return ascending ? a - b : b - a;
  }

  function showSorting(header, field, ascending) {
    for (const button of header.querySelectorAll("[data-sort]")) {
      const selected = button.dataset.sort === field;
      button.firstElementChild.textContent = selected ? (ascending ? "↑" : "↓") : "";
      if (selected) button.parentElement.setAttribute("aria-sort", ascending ? "ascending" : "descending");
      else button.parentElement.removeAttribute("aria-sort");
    }
  }

  function matchingThemes() {
    const field = state.themeSort;
    return (scope?.themes || []).filter((item) =>
      item.stocks >= state.minimum &&
      (item.name.toLowerCase().includes(state.query) || item.code.toLowerCase().includes(state.query))
    ).sort((a, b) => numericOrder(a[field], b[field], state.themeAscending) ||
      b.stocks - a.stocks || b.sealCount - a.sealCount || a.code.localeCompare(b.code)
    );
  }

  function formatShare(value) {
    return Number.isFinite(value) ? share.format(value) : "—";
  }

  function renderThemes(results = matchingThemes()) {
    showSorting(themeSortHeader, state.themeSort, state.themeAscending);
    const start = pageContext("theme", results.length);
    themeRows.replaceChildren();
    if (!results.length) emptyRow(themeRows, "暂无符合条件的概念。");
    for (const item of results.slice(start, start + pageSize)) {
      const row = themeRows.insertRow();
      const button = append(row.insertCell(), "button", item.name);
      button.type = "button";
      button.dataset.theme = item.code;
      selectRow(button, item.code === state.theme);
      const coverage = row.insertCell();
      const eligible = Number.isFinite(item.eligibleStockCount) ? int.format(item.eligibleStockCount) : "—";
      append(coverage, "span", formatShare(item.coverageRate), "mainline-coverage-rate");
      append(coverage, "span", int.format(item.stocks) + " / " + eligible + " 只", "mainline-samples");
      row.insertCell().textContent = int.format(item.stocks);
      row.insertCell().textContent = int.format(item.sealCount);
      const metric = row.insertCell();
      metric.textContent = formatCoefficient(item.medianCorrelation);
      append(metric, "span", int.format(item.validCorrelationCount) + " / " + int.format(item.stocks) + " 只股",
        "mainline-samples");
    }
  }

  function stockSealRate(item) {
    return item.touchCount ? item.sealCount / item.touchCount : null;
  }

  function sortMembers(a, b) {
    const field = state.sort;
    const order = field === "symbol" ? (state.ascending ? a.symbol.localeCompare(b.symbol) : b.symbol.localeCompare(a.symbol)) :
      numericOrder(field === "sealRate" ? stockSealRate(a) : a[field],
        field === "sealRate" ? stockSealRate(b) : b[field], state.ascending);
    return order || b.sealCount - a.sealCount ||
      b.touchCount - a.touchCount || a.symbol.localeCompare(b.symbol);
  }

  function renderMembers() {
    const members = (theme?.memberRows || []).filter((item) => item.sealCount > 0).sort(sortMembers);
    const start = pageContext("member", members.length);
    byId("members-note").textContent = theme ? theme.name + " · " + int.format(members.length) + " 只封板股" : "";
    byId("member-feedback").textContent = theme ? state.day + " · 涨停封板 " + roles.up + " 只 · 跌停封板 " + (roles.down === null ? "—" : roles.down + " 只") : "";
    showSorting(sortHeader, state.sort, state.ascending);
    memberRows.replaceChildren();
    if (!members.length) emptyRow(memberRows, "请选择概念。");
    for (const item of members.slice(start, start + pageSize)) {
      const row = memberRows.insertRow();
      const button = append(row.insertCell(), "button", item.name || item.symbol);
      button.type = "button";
      button.dataset.stock = item.symbol;
      if (item.name) append(button, "span", item.symbol, "security-code");
      const profile = append(button.parentElement, "button", "个股资料", "review-stock-profile");
      profile.type = "button";
      profile.setAttribute("aria-label", "查看 " + (item.name || item.symbol) + " 的基本信息");
      profile.addEventListener("click", () => document.dispatchEvent(new CustomEvent("quote-review:open-stock", {
        detail: {symbol: item.symbol, date: state.day},
      })));
      selectRow(button, item.symbol === state.stock);
      const role = roles.rows.get(item.symbol);
      const roleCell = row.insertCell();
      roleCell.textContent = role?.labels.join(" · ") || "—";
      if (role) append(roleCell, "span", "窗口首次 " + role.date.slice(5) + (role.time ? " " + role.time : "") +
        (role.cap ? " · " + capFormat.format(role.cap / 1e8) + " 亿" : ""), "mainline-samples");
      row.insertCell().textContent = int.format(item.sealCount);
      row.insertCell().textContent = int.format(item.touchCount);
      row.insertCell().textContent = formatShare(stockSealRate(item));
      const metric = row.insertCell();
      metric.textContent = formatCoefficient(item.correlation);
      append(metric, "span", int.format(item.validCount) + " 日有效", "mainline-samples");
      let lastSeal = "";
      for (const event of scope.events) {
        if (event.symbol === item.symbol && event.sealed && event.date > lastSeal &&
            inputs[2].membersByDate[event.date]?.[item.symbol]?.includes(theme.code)) lastSeal = event.date;
      }
      const sealEvent = eventByStockDay.get(lastSeal + "|" + item.symbol);
      window.SealOrders.appendCells(row, window.SealOrders.get(lastSeal, item.symbol, "up"),
        sealEvent?.amount, lastSeal ? "封板日期 " + lastSeal : "");
    }
  }

  function formatPercent(value) {
    return percent.format(Math.abs(value) < .05 ? 0 : value) + "%";
  }

  function drawChart() {
    const points = pair?.points || [];
    const values = points.flatMap((point) => [point.anchor, point.peer]).filter(Number.isFinite);
    canvas.hidden = !values.length;
    byId("chart-empty").hidden = Boolean(values.length);
    if (!values.length) return;
    const { width, height } = canvas.getBoundingClientRect();
    if (width < 100 || height < 50) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    const context = canvas.getContext("2d");
    if (!context) return;
    const style = getComputedStyle(canvas);
    const color = (name) => style.getPropertyValue(name).trim();
    const min = Math.min(0, ...values);
    const max = Math.max(0, ...values, min + 1);
    const ticks = Array.from({ length: 5 }, (_, index) => min + index * (max - min) / 4);
    context.setTransform(dpr, 0, 0, dpr, 0, 0);
    context.font = "11px " + style.fontFamily;
    const left = 10 + Math.max(...ticks.map((value) => context.measureText(formatPercent(value)).width));
    const right = width - 11;
    const top = 12;
    const bottom = height - 25;
    const x = (index) => points.length === 1 ? (left + right) / 2 :
      left + (right - left) * index / (points.length - 1);
    const y = (value) => bottom - (bottom - top) * (value - min) / (max - min);
    context.fillStyle = color("--muted");
    context.strokeStyle = color("--line");
    context.textAlign = "right";
    context.textBaseline = "middle";
    for (const value of ticks) {
      const heightPosition = y(value);
      context.beginPath();
      context.moveTo(left, heightPosition);
      context.lineTo(right, heightPosition);
      context.stroke();
      context.fillText(formatPercent(value), left - 5, heightPosition);
    }
    const xTicks = new Set([0, Math.floor((points.length - 1) / 2), points.length - 1]);
    context.textBaseline = "top";
    for (const index of xTicks) {
      context.textAlign = points.length === 1 ? "center" :
        index === 0 ? "left" : index === points.length - 1 ? "right" : "center";
      context.fillText(points[index].date.slice(5), x(index), bottom + 8);
    }
    context.lineWidth = 2;
    context.lineJoin = "round";
    context.lineCap = "round";
    for (const [key, paint, dash] of [["anchor", "--accent", []], ["peer", "--amber", [5, 4]]]) {
      context.strokeStyle = color(paint);
      context.fillStyle = color(paint);
      context.setLineDash(dash);
      context.beginPath();
      let continuous = false;
      const isolated = [];
      for (const [index, point] of points.entries()) {
        if (!Number.isFinite(point[key])) {
          continuous = false;
          continue;
        }
        if (continuous) context.lineTo(x(index), y(point[key]));
        else {
          context.moveTo(x(index), y(point[key]));
          if (!Number.isFinite(points[index + 1]?.[key])) isolated.push(index);
        }
        continuous = true;
      }
      context.stroke();
      context.setLineDash([]);
      for (const index of isolated) {
        context.beginPath();
        context.arc(x(index), y(points[index][key]), 2.5, 0, 2 * Math.PI);
        context.fill();
      }
    }
  }

  function renderPair() {
    const peer = peers.find((item) => item.symbol === state.peer);
    const labels = stock ? [stock.name || stock.symbol, peer ? peer.name || peer.symbol :
      theme.name + "（剔除该股）"] : ["", ""];
    pair = stock ? (peer ? scope.compareStocks(stock.symbol, peer.symbol) :
      scope.compareTheme(theme.code, stock.symbol)) : null;
    byId("anchor-label").textContent = labels[0];
    byId("peer-label").textContent = labels[1];
    byId("legend").hidden = !stock;
    byId("pair-note").textContent = pair ? "Pearson " + formatCoefficient(pair.correlation) +
      " · " + int.format(pair.validCount) + " 日同日收益" +
      (pair.minCount ? " · 门槛 " + int.format(pair.minCount) + " 日" : "") : "请选择封板股。";
    canvas.setAttribute("aria-label", labels.filter(Boolean).join(" 与 ") + "累计收益走势");
    drawChart();
  }

  function chooseStock(symbol) {
    stock = theme?.memberRows.find((member) => member.symbol === symbol);
    state.stock = stock?.symbol || "";
    peers = stock ? scope.stockPeers(theme.code, state.stock) : [];
    state.peer = "";
    peerSelect.replaceChildren();
    append(peerSelect, "option", stock ? theme.name + "（剔除该股）" : "暂无对照").value = "";
    for (const peer of peers) {
      append(peerSelect, "option", (peer.name || peer.symbol) + " · " + formatCoefficient(peer.correlation)).value = peer.symbol;
    }
    peerSelect.disabled = !stock;
    renderMembers();
    renderPair();
  }

  function chooseTheme(code, results) {
    theme = scope?.themes.find((item) => item.code === code);
    state.theme = theme?.code || "";
    roles = window.MainlineRoles.describe(scope, theme, inputs[2], eligibleMembers, dailyReview, state.day);
    renderThemes(results);
    const top = (theme?.memberRows || []).filter((item) => item.sealCount > 0).sort(sortMembers)[0];
    chooseStock(top?.symbol);
  }

  function syncThemeSelection() {
    state.themePage = 0;
    state.memberPage = 0;
    const available = matchingThemes();
    const selected = available.find((item) => item.code === state.theme);
    chooseTheme((selected || available[0])?.code, available);
  }

  function renderWindow() {
    scope = state.day ? analytics.scope(...inputs, state.day, state.window, eligibleMembers) : null;
    const covered = scope?.dates || [];
    byId("range").textContent = covered.length ?
      covered[0] + " 至 " + covered[covered.length - 1] + " · " + covered.length + " 个交易日" :
      "暂无可用的涨停主线数据";
    syncThemeSelection();
  }

  for (const day of dates.slice().reverse()) append(dateSelect, "option", day).value = day;
  dateSelect.value = state.day;
  dateSelect.disabled = !dates.length;
  windowSelect.value = String(state.window);
  windowSelect.disabled = !dates.length;
  dateSelect.addEventListener("change", () => {
    state.day = dateSelect.value;
    renderWindow();
  });
  windowSelect.addEventListener("change", () => {
    state.window = Number(windowSelect.value);
    renderWindow();
  });
  themeSearch.addEventListener("input", () => {
    state.query = themeSearch.value.trim().toLowerCase();
    state.themePage = 0;
    renderThemes();
  });
  minimumSelect.addEventListener("change", () => {
    state.minimum = Number(minimumSelect.value);
    syncThemeSelection();
  });
  themeSortHeader.addEventListener("click", (event) => {
    const button = event.target.closest("[data-sort]");
    if (!button) return;
    const field = button.dataset.sort;
    state.themeAscending = field === state.themeSort ? !state.themeAscending : false;
    state.themeSort = field;
    state.themePage = 0;
    renderThemes();
  });
  themeRows.addEventListener("click", (event) => {
    const button = event.target.closest("[data-theme]");
    if (!button) return;
    state.memberPage = 0;
    chooseTheme(button.dataset.theme);
    themeRows.querySelector('[aria-pressed="true"]')?.focus();
  });
  memberRows.addEventListener("click", (event) => {
    const button = event.target.closest("[data-stock]");
    if (!button) return;
    chooseStock(button.dataset.stock);
    memberRows.querySelector('[aria-pressed="true"]')?.focus();
  });
  peerSelect.addEventListener("change", () => {
    state.peer = peerSelect.value;
    renderPair();
  });
  sortHeader.addEventListener("click", (event) => {
    const button = event.target.closest("[data-sort]");
    if (!button) return;
    const field = button.dataset.sort;
    state.ascending = field === state.sort ? !state.ascending : field === "symbol";
    state.sort = field;
    state.memberPage = 0;
    renderMembers();
  });
  for (const [kind, render] of [["theme", renderThemes], ["member", renderMembers]]) {
    for (const [direction, offset] of [["previous", -1], ["next", 1]]) {
      byId(kind + "-" + direction).addEventListener("click", () => {
        state[kind + "Page"] += offset;
        render();
      });
    }
  }
  if (window.ResizeObserver) new ResizeObserver(drawChart).observe(canvas);
  else {
    window.addEventListener("resize", drawChart);
    document.getElementById("factor-mainline-tab")?.addEventListener("click", () => requestAnimationFrame(drawChart));
  }
  renderWindow();
})();
