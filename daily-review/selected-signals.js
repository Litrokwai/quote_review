(() => {
  "use strict";

  const byId = (id) => document.getElementById(id);
  const source = byId("selected-signals-data");
  const tabs = byId("selected-signals-tabs");
  if (!source || !tabs) return;

  const { dates, holdingPeriods, events, coverage } = JSON.parse(source.textContent);
  const reviewDate = byId("review-date");
  const dateSelect = byId("selected-signals-date");
  const windowSelect = byId("selected-signals-window");
  const performanceRows = byId("selected-signals-rows");
  const dailyRows = byId("selected-signals-daily-rows");
  const sessionRows = byId("selected-signals-session-rows");
  const calendarPositions = new Map(dates.map((day, index) => [day, index]));
  const eventsByDate = new Map();
  const count = new Intl.NumberFormat("zh-CN");
  const percent = new Intl.NumberFormat("zh-CN", { style: "percent", maximumFractionDigits: 1 });
  const number = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 2 });
  const signed = new Intl.NumberFormat("zh-CN", {
    minimumFractionDigits: 2, maximumFractionDigits: 2, signDisplay: "exceptZero"
  });
  const amount = (value) => count.format(value);
  const bandNames = {
    "early-am": "上午 10:30 前", "late-am": "上午 10:30 起",
    "early-pm": "下午 14:00 前", "late-pm": "下午 14:00 起"
  };
  const commonMethod = "收益取信号日收盘至 T+N 交易日收盘的复权价格。各期仅统计截至所选交易日已到期、收益有效的事件。";
  const benchmarkMethod = "基准取入选股所在日期的全部主板收盘涨停股，并按当天的有效入选样本数对日均值加权。";
  const factors = {
    breakout: {
      method: "收盘涨停且当日复权收盘价高于前 20 个交易日的最高复权价，成交量至少是前 5 个交易日日均量的 1.5 倍。",
      columns: ["股票", "高于前高", "成交量倍数"],
      cells: (event) => [percent.format(event.breakout.gain), number.format(event.breakout.volumeMultiple) + " 倍"],
      compare: (a, b) => b.breakout.gain - a.breakout.gain || b.breakout.volumeMultiple - a.breakout.volumeMultiple,
    },
    seal: {
      method: "封单比率 = 日榜封单额 / 当日成交额。榜单封单额的采集时点未知。在同日数据有效的主板收盘涨停股中取比率前 25%，阈值并列均计入。首次封板 09:25–11:30 归上午，13:00–15:00 归下午。",
      columns: ["股票", "首次封板", "封板时段", "封单比率"],
      cells: (event) => [event.seal.time, bandNames[event.seal.band] || (event.seal.session === "am" ? "上午" : "下午"), percent.format(event.seal.ratio)],
      compare: (a, b) => b.seal.ratio - a.seal.ratio,
    },
    industry: {
      method: "按 T−1 归属的申万一级行业计算过去 20 个交易日的个股复合收益减行业复合收益。收盘涨停且超额收益位居有效主板样本前 20% 入选，阈值并列均计入。",
      columns: ["股票", "申万一级行业", "前 20 日超额", "主板排名"],
      cells: (event) => [event.industry.name, signed.format(event.industry.excess * 100) + " 个百分点",
        amount(event.industry.rank) + " / " + amount(event.industry.universe)],
      compare: (a, b) => a.industry.rank - b.industry.rank,
    },
  };
  const standardColumns = ["持有期", "有效样本", "上涨比例", "平均收益", "收益中位数", "同日全部涨停均值", "相对同日涨停"];
  const sealColumns = ["持有期", "上午有效封单", "上午强封单", "下午有效封单", "下午强封单", "同日强封差（上午−下午）"];
  let active = "breakout";
  let preferredDate = reviewDate?.value || "";
  let preferredWindow = windowSelect.value;
  let coveredDates = [];

  for (const event of events) {
    if (!eventsByDate.has(event.date)) eventsByDate.set(event.date, []);
    eventsByDate.get(event.date).push(event);
  }

  function append(parent, tag, value) {
    const node = document.createElement(tag);
    node.textContent = value;
    parent.append(node);
    return node;
  }

  function setColumns(container, names) {
    container.replaceChildren();
    const row = container.insertRow();
    for (const name of names) append(row, "th", name).scope = "col";
  }

  function emptyRow(container, width, message) {
    const cell = container.insertRow().insertCell();
    cell.className = "selected-signals-empty";
    cell.colSpan = width;
    cell.textContent = message;
  }

  function returnCell(row, value, unit = "%") {
    const cell = row.insertCell();
    cell.textContent = value === null ? "—" : signed.format(value) + unit;
    if (value > 0) cell.dataset.sign = "up";
    if (value < 0) cell.dataset.sign = "down";
    return cell;
  }

  function median(values) {
    if (!values.length) return null;
    const sorted = values.slice().sort((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
  }

  function stats(values) {
    return values.length ? {
      mean: values.reduce((sum, value) => sum + value, 0) / values.length,
      positive: values.filter((value) => value > 0).length / values.length,
    } : { mean: null, positive: null };
  }

  function renderStandard(row, maturedDays, column) {
    const values = [];
    let matured = 0;
    let benchmarkWeighted = 0;
    let benchmarkCount = 0;
    let pairedDays = 0;
    for (const day of maturedDays) {
      let signalCount = 0;
      let total = 0;
      let totalCount = 0;
      for (const event of eventsByDate.get(day) || []) {
        if (event[active]) matured += 1;
        const value = event.forwardClose[column];
        if (!Number.isFinite(value)) continue;
        total += value;
        totalCount += 1;
        if (!event[active]) continue;
        values.push(value);
        signalCount += 1;
      }
      if (signalCount) {
        benchmarkWeighted += total / totalCount * signalCount;
        benchmarkCount += totalCount;
        pairedDays += 1;
      }
    }
    const { mean, positive } = stats(values);
    const benchmark = values.length ? benchmarkWeighted / values.length : null;
    const samples = row.insertCell();
    samples.textContent = amount(values.length) + " 条";
    append(samples, "small", amount(matured) + " 条到期");
    row.insertCell().textContent = positive === null ? "—" : percent.format(positive);
    returnCell(row, mean);
    returnCell(row, median(values));
    const baseline = returnCell(row, benchmark);
    if (pairedDays) append(baseline, "small", amount(pairedDays) + " 日 · " + amount(benchmarkCount) + " 条");
    returnCell(row, benchmark === null ? null : mean - benchmark, " 个百分点");
  }

  function renderSealComparison(row, maturedDays, column) {
    const groups = [
      { session: "am", strong: false, returns: [], matured: 0 },
      { session: "am", strong: true, returns: [], matured: 0 },
      { session: "pm", strong: false, returns: [], matured: 0 },
      { session: "pm", strong: true, returns: [], matured: 0 },
    ];
    const pairedDifferences = [];
    for (const day of maturedDays) {
      const dailyStrong = { am: [], pm: [] };
      for (const event of eventsByDate.get(day) || []) {
        if (!event.seal) continue;
        const value = event.forwardClose[column];
        if (event.seal.strong && Number.isFinite(value)) dailyStrong[event.seal.session].push(value);
        for (const group of groups) {
          if (event.seal.session !== group.session || (group.strong && !event.seal.strong)) continue;
          group.matured += 1;
          if (Number.isFinite(value)) group.returns.push(value);
        }
      }
      if (dailyStrong.am.length && dailyStrong.pm.length) {
        pairedDifferences.push(stats(dailyStrong.am).mean - stats(dailyStrong.pm).mean);
      }
    }
    for (const group of groups) {
      const { mean, positive } = stats(group.returns);
      const cell = returnCell(row, mean);
      const up = positive !== null ? "上涨 " + percent.format(positive) + " · " : "";
      append(cell, "small", up + amount(group.returns.length) + " / " + amount(group.matured) + " 到期");
    }
    const difference = returnCell(row, stats(pairedDifferences).mean, " 个百分点");
    if (pairedDifferences.length) append(difference, "small", amount(pairedDifferences.length) + " 个同日样本");
  }

  function renderSessionMix(windowDates) {
    byId("selected-signals-session").hidden = active !== "seal" || !windowDates.length;
    if (active !== "seal" || !windowDates.length) return;
    sessionRows.replaceChildren();
    const periods = [
      ["am", "上午", null], ["am", bandNames["early-am"], "early-am"], ["am", bandNames["late-am"], "late-am"],
      ["pm", "下午", null], ["pm", bandNames["early-pm"], "early-pm"], ["pm", bandNames["late-pm"], "late-pm"],
    ];
    for (const [session, label, band] of periods) {
      const ratios = [];
      let strong = 0;
      for (const day of windowDates) {
        for (const event of eventsByDate.get(day) || []) {
          if (event.seal?.session !== session || (band && event.seal.band !== band)) continue;
          ratios.push(event.seal.ratio);
          if (event.seal.strong) strong += 1;
        }
      }
      const row = sessionRows.insertRow();
      if (band) row.dataset.band = band;
      append(row, "th", label).scope = "row";
      row.insertCell().textContent = amount(ratios.length);
      row.insertCell().textContent = amount(strong);
      row.insertCell().textContent = ratios.length ? percent.format(strong / ratios.length) : "—";
      row.insertCell().textContent = ratios.length ? percent.format(median(ratios)) : "—";
    }
  }

  function renderDaily(day) {
    const factor = factors[active];
    setColumns(byId("selected-signals-daily-columns"), factor.columns);
    dailyRows.closest("table").dataset.signal = active;
    dailyRows.replaceChildren();
    const record = coverage[active]?.[day];
    if (!record) {
      byId("selected-signals-daily-note").textContent = "";
      emptyRow(dailyRows, factor.columns.length, "暂无对应交易日的数据。");
      return;
    }
    const candidates = (eventsByDate.get(day) || []).filter((event) => active === "seal" ?
      event.seal?.strong : Boolean(event[active])).sort(factor.compare);
    byId("selected-signals-daily-note").textContent = day + " · 入选 " + amount(candidates.length) + " 只";
    if (!candidates.length) {
      emptyRow(dailyRows, factor.columns.length, "当日没有满足条件的股票。");
      return;
    }
    const profilesAvailable = Array.from(reviewDate?.options || []).some((option) => option.value === day);
    for (const event of candidates) {
      const row = dailyRows.insertRow();
      const stockCell = append(row, "th", "");
      stockCell.scope = "row";
      const stock = profilesAvailable ? append(stockCell, "button", "") : stockCell;
      if (profilesAvailable) {
        stock.type = "button";
        stock.className = "review-stock-link";
        stock.addEventListener("click", () => document.dispatchEvent(new CustomEvent("quote-review:open-stock", {
          detail: { symbol: event.symbol, date: day },
        })));
      }
      append(stock, "span", event.name || event.symbol).className = "security-name";
      if (event.name) append(stock, "span", event.symbol).className = "security-code";
      for (const value of factor.cells(event)) row.insertCell().textContent = value;
    }
  }

  function render() {
    const day = dateSelect.value;
    const cutoff = calendarPositions.get(day);
    const start = calendarPositions.get(coveredDates[0]);
    const available = cutoff === undefined ? 0 : cutoff - start + 1;
    for (const option of windowSelect.options) {
      if (option.value === "all") continue;
      option.disabled = Number(option.value) > available;
      option.textContent = option.value + " 个交易日" + (option.disabled ? "（数据不足）" : "");
    }
    windowSelect.disabled = !available;
    windowSelect.value = Number(preferredWindow) <= available ? preferredWindow : "all";
    const size = windowSelect.value === "all" ? available : Number(windowSelect.value);
    const windowDates = available ? dates.slice(cutoff - size + 1, cutoff + 1) : [];
    const records = coverage[active] || {};
    const columnNames = active === "seal" ? sealColumns : standardColumns;
    setColumns(byId("selected-signals-columns"), columnNames);
    performanceRows.replaceChildren();
    byId("selected-signals-method").textContent = factors[active].method + commonMethod +
      (active === "seal" ? "收益表显示均值，样本数为有效数／到期数。同日强封差仅在上午和下午均有有效强封单收益的信号日计算，各日等权。" : benchmarkMethod);

    if (windowDates.length) {
      const covered = windowDates.filter((key) => records[key]);
      const totals = covered.reduce((sum, key) => {
        sum.checked += records[key].checked;
        sum.closed += records[key].closed;
        sum.matched += records[key].matched;
        return sum;
      }, { checked: 0, closed: 0, matched: 0 });
      byId("selected-signals-coverage").textContent = windowDates[0] + " 至 " + day + " · 覆盖 " +
        amount(covered.length) + " / " + amount(windowDates.length) + " 日 · 入选 " + amount(totals.matched) +
        " 条 · 可计算 " + amount(totals.checked) + " / " + amount(totals.closed) + " 条封板";
      for (const [column, holdingPeriod] of holdingPeriods.entries()) {
        const row = performanceRows.insertRow();
        append(row, "th", "T+" + holdingPeriod).scope = "row";
        const maturedDays = windowDates.slice(0, Math.max(0, windowDates.length - holdingPeriod))
          .filter((key) => records[key]);
        if (active === "seal") renderSealComparison(row, maturedDays, column);
        else renderStandard(row, maturedDays, column);
      }
      renderSessionMix(covered);
    } else {
      byId("selected-signals-coverage").textContent = "暂无对应交易日的回测数据";
      emptyRow(performanceRows, columnNames.length, "请选择有数据的截至交易日。");
      renderSessionMix([]);
    }
    renderDaily(day);
  }

  function updateDates() {
    const records = coverage[active] || {};
    coveredDates = dates.filter((day) => records[day]);
    dateSelect.replaceChildren();
    for (const day of coveredDates.slice().reverse()) dateSelect.add(new Option(day, day));
    const selected = preferredDate ? coveredDates.findLast((day) => day <= preferredDate) : coveredDates.at(-1);
    dateSelect.value = selected || "";
    dateSelect.disabled = !coveredDates.length;
    render();
  }

  function selectTab(selected) {
    for (const tab of tabs.querySelectorAll('[role="tab"]')) {
      const isActive = tab === selected;
      tab.setAttribute("aria-selected", String(isActive));
      tab.tabIndex = isActive ? 0 : -1;
    }
    byId("selected-signals-panel").setAttribute("aria-labelledby", selected.id);
    active = selected.dataset.signal;
    updateDates();
  }

  tabs.addEventListener("click", (event) => {
    const selected = event.target.closest('[role="tab"]');
    if (selected) selectTab(selected);
  });
  tabs.addEventListener("keydown", (event) => {
    const items = Array.from(tabs.querySelectorAll('[role="tab"]'));
    const index = items.indexOf(event.target);
    if (index < 0) return;
    let selected;
    if (event.key === "ArrowLeft") selected = items.at(index - 1);
    if (event.key === "ArrowRight") selected = items[(index + 1) % items.length];
    if (event.key === "Home") selected = items[0];
    if (event.key === "End") selected = items.at(-1);
    if (!selected) return;
    event.preventDefault();
    selectTab(selected);
    selected.focus();
  });
  dateSelect.addEventListener("change", () => { preferredDate = dateSelect.value; render(); });
  windowSelect.addEventListener("change", () => { preferredWindow = windowSelect.value; render(); });
  document.addEventListener("review-date-updated", () => {
    preferredDate = reviewDate.value;
    updateDates();
  });
  updateDates();
})();
