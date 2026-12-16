(() => {
  "use strict";

  const { days, backtest } = JSON.parse(document.getElementById("bottom-reversal-data").textContent);
  const date = document.getElementById("review-date");
  const status = document.getElementById("bottom-reversal-status");
  const rows = document.getElementById("bottom-reversal-rows");
  const percentage = new Intl.NumberFormat("zh-CN", {style: "percent", maximumFractionDigits: 1});
  const multiple = new Intl.NumberFormat("zh-CN", {maximumFractionDigits: 2});
  const count = new Intl.NumberFormat("zh-CN");
  const signed = new Intl.NumberFormat("zh-CN", {
    signDisplay: "exceptZero", minimumFractionDigits: 2, maximumFractionDigits: 2
  });
  const performanceDate = document.getElementById("bottom-reversal-date");
  const performanceWindow = document.getElementById("bottom-reversal-window");
  const performanceRows = document.getElementById("bottom-reversal-performance-rows");
  const performanceNote = document.getElementById("bottom-reversal-performance-note");
  const calendar = backtest?.dates || [];
  const historyStart = Math.max(0, calendar.indexOf(backtest?.historyStart));
  const historicalDates = calendar.slice(historyStart).filter((day) => !backtest?.latest || day <= backtest.latest);
  const eventsByDate = new Map();
  let preferredWindow = performanceWindow?.value;

  for (const event of backtest?.events || []) {
    if (!eventsByDate.has(event.date)) eventsByDate.set(event.date, []);
    eventsByDate.get(event.date).push(event);
  }

  function renderDaily() {
    const day = date.value;
    const record = days[day];
    rows.replaceChildren();
    status.textContent = record ? "命中 " + record.matches.length + " 只 · 涨停封板 " + record.closed +
      " 只 · 可计算 " + record.checked + " 只" : "暂无所选日期的历史行情样本";
    if (!record?.matches.length) {
      const cell = rows.insertRow().insertCell();
      cell.colSpan = 8;
      cell.className = "reversal-empty";
      cell.textContent = record?.checked ? "当日无个股同时满足全部条件。" : "暂无可计算的封板个股。";
      return;
    }
    for (const candidate of record.matches.slice().sort((a, b) => b.volumeMultiple - a.volumeMultiple)) {
      const row = rows.insertRow();
      const button = document.createElement("button");
      button.type = "button";
      button.className = "review-stock-link";
      button.textContent = candidate.name + " " + candidate.symbol;
      button.addEventListener("click", () => document.dispatchEvent(new CustomEvent("quote-review:open-stock", {
        detail: {symbol: candidate.symbol, date: day},
      })));
      row.insertCell().append(button);
      row.insertCell().textContent = candidate.industry || "—";
      row.insertCell().textContent = candidate.height ? candidate.height + " 板" : "—";
      row.insertCell().textContent = candidate.firstSealTime || "—";
      row.insertCell().textContent = percentage.format(candidate.rangePosition);
      row.insertCell().textContent = percentage.format(candidate.drawdown);
      row.insertCell().textContent = percentage.format(candidate.breakout);
      row.insertCell().textContent = multiple.format(candidate.volumeMultiple) + " 倍";
    }
  }

  function appendSmall(cell, text) {
    const detail = document.createElement("small");
    detail.textContent = text;
    cell.append(detail);
  }

  function renderReturn(cell, value, unit) {
    cell.textContent = Number.isFinite(value) ? signed.format(value) + unit : "—";
    if (value > 0) cell.dataset.sign = "up";
    if (value < 0) cell.dataset.sign = "down";
  }

  function renderHoldingPeriod(windowDates, holdingPeriod, column) {
    const returns = [];
    let matured = 0;
    let benchmarkWeighted = 0;
    let benchmarkCount = 0;
    let pairedDays = 0;
    const maturedDates = windowDates.slice(0, Math.max(0, windowDates.length - holdingPeriod));
    for (const day of maturedDates) {
      let daySignalCount = 0;
      let dayBenchmarkCount = 0;
      let dayBenchmarkTotal = 0;
      for (const event of eventsByDate.get(day) || []) {
        const result = event.forwardClose[column];
        if (event.matched) matured += 1;
        if (!Number.isFinite(result)) continue;
        dayBenchmarkCount += 1;
        dayBenchmarkTotal += result;
        if (event.matched) {
          returns.push(result);
          daySignalCount += 1;
        }
      }
      if (daySignalCount) {
        benchmarkWeighted += dayBenchmarkTotal / dayBenchmarkCount * daySignalCount;
        benchmarkCount += dayBenchmarkCount;
        pairedDays += 1;
      }
    }

    const sampleCount = returns.length;
    const mean = sampleCount ? returns.reduce((sum, value) => sum + value, 0) / sampleCount : null;
    const positive = sampleCount ? returns.filter((value) => value > 0).length / sampleCount : null;
    returns.sort((a, b) => a - b);
    const median = sampleCount ?
      (returns[Math.floor((sampleCount - 1) / 2)] + returns[Math.floor(sampleCount / 2)]) / 2 : null;
    const benchmark = sampleCount ? benchmarkWeighted / sampleCount : null;

    const row = performanceRows.insertRow();
    const label = document.createElement("th");
    label.scope = "row";
    label.textContent = "T+" + holdingPeriod;
    row.append(label);
    const sample = row.insertCell();
    sample.textContent = count.format(sampleCount) + " 条";
    appendSmall(sample, count.format(matured) + " 条到期");
    row.insertCell().textContent = positive === null ? "—" : percentage.format(positive);
    renderReturn(row.insertCell(), mean, "%");
    renderReturn(row.insertCell(), median, "%");
    const benchmarkCell = row.insertCell();
    renderReturn(benchmarkCell, benchmark, "%");
    if (pairedDays) appendSmall(benchmarkCell, count.format(pairedDays) + " 日 · " + count.format(benchmarkCount) + " 条");
    renderReturn(row.insertCell(), sampleCount ? mean - benchmark : null, " 个百分点");
  }

  function renderPerformance() {
    const cutoff = historicalDates.indexOf(performanceDate.value);
    const available = cutoff + 1;
    for (const option of performanceWindow.options) {
      if (option.value === "all") continue;
      option.disabled = Number(option.value) > available;
      option.textContent = option.value + " 个交易日" + (option.disabled ? "（数据不足）" : "");
    }
    performanceWindow.disabled = !available;
    performanceWindow.value = Number(preferredWindow) <= available ? preferredWindow : "all";
    performanceRows.replaceChildren();

    if (!available) {
      performanceNote.textContent = "暂无可回测的交易日";
      const cell = performanceRows.insertRow().insertCell();
      cell.colSpan = 7;
      cell.className = "reversal-empty";
      cell.textContent = "暂无对应日期的历史封板与复权行情。";
      return;
    }

    const windowLength = performanceWindow.value === "all" ? available : Number(performanceWindow.value);
    const windowDates = historicalDates.slice(available - windowLength, available);
    let closed = 0;
    let checked = 0;
    let matched = 0;
    for (const day of windowDates) {
      const coverage = backtest.checkedByDate?.[day];
      closed += coverage?.closed || 0;
      checked += coverage?.checked || 0;
      matched += coverage?.matched || 0;
    }
    performanceNote.textContent = windowDates[0] + " 至 " + performanceDate.value + " · " +
      count.format(windowLength) + " 个交易日 · 入选 " + count.format(matched) + " 条 · 可筛选 " +
      count.format(checked) + " / " + count.format(closed) + " 条封板";
    for (const [column, holdingPeriod] of backtest.holdingPeriods.entries()) {
      renderHoldingPeriod(windowDates, holdingPeriod, column);
    }
  }

  function followReviewDate() {
    if (!performanceDate) return;
    const reviewDay = date.value;
    performanceDate.value = reviewDay ?
      historicalDates.findLast((day) => day <= reviewDay) || "" : historicalDates.at(-1) || "";
    renderPerformance();
  }

  if (performanceDate) {
    for (const day of historicalDates.slice().reverse()) {
      performanceDate.add(new Option(day, day));
    }
    performanceDate.disabled = !historicalDates.length;
    performanceDate.addEventListener("change", renderPerformance);
    performanceWindow.addEventListener("change", () => {
      preferredWindow = performanceWindow.value;
      renderPerformance();
    });
  }
  document.addEventListener("review-date-updated", () => {
    renderDaily();
    followReviewDate();
  });
  renderDaily();
  followReviewDate();
})();
