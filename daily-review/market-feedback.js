(() => {
  "use strict";

  const byId = (id) => document.getElementById(id);
  const windowSelect = byId("feedback-window");
  const read = (id) => JSON.parse(byId(id).textContent);
  const count = new Intl.NumberFormat("zh-CN");
  const ratio = new Intl.NumberFormat("zh-CN", {maximumFractionDigits: 2});
  const pct = new Intl.NumberFormat("zh-CN", {style: "percent", maximumFractionDigits: 2, signDisplay: "exceptZero"});
  const rho = new Intl.NumberFormat("zh-CN", {minimumFractionDigits: 3, maximumFractionDigits: 3});
  const tradingDays = read("market-daily-returns");
  const breadthData = read("market-breadth-data");
  const rowsByDay = breadthData.days;
  const indexes = Object.entries(tradingDays.benchmarks);
  const dateIndex = new Map(tradingDays.dates.map((day, index) => [day, index]));
  let currentDay;

  function ratioText(up, down) {
    if (!Number.isFinite(up) || !Number.isFinite(down)) return "—";
    if (!down) return up ? "无下跌侧样本" : "—";
    return ratio.format(up / down) + " : 1";
  }

  function balance(up, down) {
    return Number.isFinite(up) && Number.isFinite(down) && up + down > 0 ? (up - down) / (up + down) : null;
  }

  function setSigned(element, value) {
    element.textContent = Number.isFinite(value) ? pct.format(value) : "—";
    element.dataset.sign = value > 0 ? "up" : value < 0 ? "down" : "";
  }

  function correlation(pairs) {
    const n = pairs.length;
    if (n < 10) return null;
    const meanX = pairs.reduce((sum, [x]) => sum + x, 0) / n;
    const meanY = pairs.reduce((sum, [, y]) => sum + y, 0) / n;
    let numerator = 0, sumX = 0, sumY = 0;
    for (const [x, y] of pairs) {
      numerator += (x - meanX) * (y - meanY);
      sumX += (x - meanX) ** 2;
      sumY += (y - meanY) ** 2;
    }
    return sumX && sumY ? Math.max(-1, Math.min(1, numerator / Math.sqrt(sumX * sumY))) : null;
  }

  function addCorrelationCell(row, windowDates, benchmark, breadth) {
    const pairs = [];
    for (const day of windowDates) {
      const data = rowsByDay[day];
      const move = benchmark.returns[dateIndex.get(day)];
      const signal = breadth ? balance(data?.up, data?.down) : balance(data?.limitUp, data?.limitDown);
      if (Number.isFinite(move) && Number.isFinite(signal)) pairs.push([move, signal]);
    }
    const value = correlation(pairs);
    const cell = row.insertCell();
    cell.textContent = Number.isFinite(value) ? rho.format(value) : "—";
    const sample = document.createElement("small");
    sample.textContent = "n=" + pairs.length;
    cell.append(sample);
  }

  function render(day) {
    currentDay = day;
    const latest = rowsByDay[day];
    const end = dateIndex.get(day);
    const dates = Number.isInteger(end) ? tradingDays.dates.slice(Math.max(0, end + 1 - Number(windowSelect.value)), end + 1) : [];
    byId("feedback-note").textContent = day + " · 沪深主板 A 股（有成交，剔除 ST、*ST 和退市整理）";
    byId("feedback-breadth-ratio").textContent = ratioText(latest?.up, latest?.down);
    byId("feedback-limit-ratio").textContent = ratioText(latest?.limitUp, latest?.limitDown);
    byId("feedback-breadth-detail").textContent = latest ?
      "上涨 " + count.format(latest.up) + " · 下跌 " + count.format(latest.down) + " · 平盘 " + count.format(latest.flat) : "缺少全市场日线";
    byId("feedback-limit-detail").textContent = latest && Number.isFinite(latest.limitUp) ?
      "涨停 " + count.format(latest.limitUp) + " · 跌停 " + count.format(latest.limitDown) : "缺少限价数据";
    setSigned(byId("feedback-net"), balance(latest?.limitUp, latest?.limitDown));
    byId("feedback-net-detail").textContent = "按收盘封板计算";
    const body = byId("feedback-index-rows");
    body.replaceChildren();
    for (const [, benchmark] of indexes) {
      const row = body.insertRow();
      const header = document.createElement("th");
      header.scope = "row";
      header.textContent = benchmark.name;
      row.append(header);
      const dailyReturn = benchmark.returns[end];
      setSigned(row.insertCell(), Number.isFinite(dailyReturn) ? dailyReturn / 100 : null);
      addCorrelationCell(row, dates, benchmark, false);
      addCorrelationCell(row, dates, benchmark, true);
    }
  }

  windowSelect.addEventListener("change", () => render(currentDay));
  window.MarketFeedback = { render };
})();
