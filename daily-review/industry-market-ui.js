(() => {
  "use strict";

  const byId = (name) => document.getElementById("industry-market-" + name);
  const analytics = window.ConceptRelations;
  if (!document.getElementById("factor-market-panel") || !analytics) return;
  const readData = (id) => {
    const text = document.getElementById(id)?.textContent.trim();
    return text ? JSON.parse(text) : { source: "", dates: [] };
  };
  const industryData = readData("industry-daily-returns");
  const marketData = readData("market-daily-returns");
  const industryDates = new Map(industryData.dates.map((day, index) => [day, index]));
  const marketDates = new Map(marketData.dates.map((day, index) => [day, index]));
  const shared = industryData.dates.filter((day) => marketDates.has(day)).sort();
  const first = shared[0];
  const last = shared[shared.length - 1];
  const dates = shared.length ? Array.from(new Set([...industryDates.keys(), ...marketDates.keys()]))
    .filter((day) => first <= day && day <= last).sort() : [];
  const industries = buildSeries(industryData.concepts, industryDates, "industry");
  const benchmarks = buildSeries(marketData.benchmarks, marketDates, "index");
  const collator = new Intl.Collator("zh-CN");
  const dateSelect = byId("date");
  const windowSelect = byId("window");
  const rows = byId("ranks");
  const industryInput = byId("industry");
  const indexInput = byId("index");
  const rho = new Intl.NumberFormat("zh-CN", { minimumFractionDigits: 3, maximumFractionDigits: 3 });
  const percent = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 2, signDisplay: "exceptZero" });
  const state = {
    industry: defaultCode(industries, "电子"),
    index: defaultCode(benchmarks, "沪深300"),
    end: dates.length - 1, window: 20
  };
  let combined = { dates, concepts: {} };
  let comparison = null;
  const charts = [
    {
      canvas: byId("performance"), empty: byId("performance-empty"), tracks: [
        { key: "anchor", color: "--accent", dash: [] }, { key: "peer", color: "--amber", dash: [5, 4] }
      ],
      describe: (point) => point.date + " · " + industries[state.industry]?.name + " " + formatMove(point.anchor) +
        " · " + benchmarks[state.index]?.name + " " + formatMove(point.peer)
    },
    {
      canvas: byId("rolling"), empty: byId("rolling-empty"),
      tracks: [{ key: "correlation", color: "--accent", dash: [] }], correlation: true,
      describe: (point) => point.date + " · Pearson " + formatRho(point.correlation) +
        " · 有效日 " + point.n + " / " + state.window
    }
  ];
  for (const [index, chart] of charts.entries()) {
    const readout = byId(index === 0 ? "performance-readout" : "rolling-readout");
    chart.pointer = window.RelationsChartPointer?.attach(chart.canvas, readout, drawCharts);
  }
  const industrySelector = attachSelector(industryInput, industries, (code) => {
    state.industry = code;
    updateScope();
  });
  const indexSelector = attachSelector(indexInput, benchmarks, (code) => {
    state.index = code;
    renderPair();
  });

  function buildSeries(records, offsets, prefix) {
    return Object.fromEntries(Object.entries(records || {}).map(([code, record]) => [
      prefix + ":" + code,
      { code, name: record.name, returns: dates.map((day) => record.returns[offsets.get(day)] ?? null) }
    ]));
  }

  function defaultCode(series, name) {
    const entries = Object.entries(series);
    return entries.find(([, row]) => row.name.replace(/\s+/g, "") === name)?.[0] || entries[0]?.[0] || "";
  }

  function append(parent, tag, value, className) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    node.textContent = value;
    parent.appendChild(node);
    return node;
  }

  function attachSelector(input, series, onSelect) {
    const idByCode = new Map(Object.entries(series).map(([id, row]) => [row.code, id]));
    const items = Object.values(series).map(({ code, name }) =>
      ({ code, name, label: name + " · " + code })
    ).sort((a, b) => collator.compare(a.name, b.name));
    if (window.RelationsCombobox) {
      return window.RelationsCombobox.attach({
        input, items, onSelect: (code) => onSelect(idByCode.get(code))
      });
    }
    const select = document.createElement("select");
    select.id = input.id;
    input.replaceWith(select);
    for (const item of items) append(select, "option", item.label).value = item.code;
    select.addEventListener("change", () => onSelect(idByCode.get(select.value)));
    return { setDisabled: (value) => { select.disabled = value; }, setSelected: (code) => { select.value = code; } };
  }

  function formatRho(value) {
    return Number.isFinite(value) ? rho.format(value === 0 ? 0 : value) : "—";
  }

  function formatMove(value) {
    return Number.isFinite(value) ? percent.format(Math.abs(value) < .005 ? 0 : value) + "%" : "—";
  }

  function renderRanks() {
    const ranked = state.industry && state.end >= 0 ?
      analytics.rank(combined, state.industry, state.end, state.window) : [];
    const available = new Set(ranked.map((row) => row.code));
    const missing = Object.entries(benchmarks)
      .filter(([code]) => !available.has(code))
      .map(([code, row]) => ({
        code, name: row.name, ...analytics.compare(combined, state.industry, code, state.end, state.window).current
      }));
    const result = [...ranked, ...missing];
    rows.replaceChildren();
    if (!result.length) {
      const cell = rows.insertRow().insertCell();
      cell.colSpan = 3;
      cell.className = "empty-cell";
      cell.textContent = "暂无大盘指数数据。";
    }
    for (const row of result) {
      const tr = rows.insertRow();
      const button = append(tr.insertCell(), "button", row.name);
      button.type = "button";
      button.dataset.index = row.code;
      append(button, "span", benchmarks[row.code].code, "security-code");
      tr.insertCell().textContent = formatRho(row.correlation);
      tr.insertCell().textContent = row.n;
    }
    byId("rank-note").textContent = industries[state.industry] ?
      industries[state.industry].name + " · " + ranked.length + " / " + result.length + " 个指数有相关系数" : "";
  }

  function chartTicks(values, correlation) {
    if (correlation) return [-1, -.5, 0, .5, 1];
    const min = Math.min(0, ...values);
    const max = Math.max(0, ...values, min + 1);
    const interval = (max - min) / 4;
    const magnitude = 10 ** Math.floor(Math.log10(interval));
    const step = ([1, 2, 2.5, 5, 10].find((factor) => factor * magnitude >= interval) || 10) * magnitude;
    const lower = Math.floor(min / step);
    const upper = Math.ceil(max / step);
    return Array.from({ length: upper - lower + 1 }, (_, index) => (index + lower) * step);
  }

  function drawChart(chart, points) {
    const { canvas, empty, tracks, correlation, pointer, describe } = chart;
    const values = points.flatMap((point) => tracks.map(({ key }) => point[key])).filter(Number.isFinite);
    canvas.hidden = !values.length;
    empty.hidden = values.length > 0;
    if (!values.length) {
      pointer?.update(null);
      pointer?.paint();
      return;
    }
    const { width, height } = canvas.getBoundingClientRect();
    if (width < 100 || height < 60) return;
    const ratio = window.devicePixelRatio || 1;
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    const context = canvas.getContext("2d");
    if (!context) return;
    const style = getComputedStyle(canvas);
    const color = (token) => style.getPropertyValue(token).trim();
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.font = "11px " + style.fontFamily;
    const ticks = chartTicks(values, correlation);
    const formatTick = correlation ? String : formatMove;
    const min = ticks[0];
    const max = ticks[ticks.length - 1];
    const left = 11 + Math.max(...ticks.map((tick) => context.measureText(formatTick(tick)).width));
    const top = 11;
    const right = width - 12;
    const bottom = height - 27;
    const x = (index) => points.length > 1 ? left + index * (right - left) / (points.length - 1) : (left + right) / 2;
    const y = (value) => bottom - (value - min) * (bottom - top) / (max - min);
    context.fillStyle = color("--muted");
    context.textAlign = "right";
    context.textBaseline = "middle";
    for (const tick of ticks) {
      context.strokeStyle = color(tick === 0 ? "--muted" : "--line");
      context.globalAlpha = tick === 0 ? .45 : 1;
      context.beginPath();
      context.moveTo(left, y(tick));
      context.lineTo(right, y(tick));
      context.stroke();
      context.globalAlpha = 1;
      context.fillText(formatTick(tick), left - 6, y(tick));
    }
    const intervals = width >= 440 ? 4 : 2;
    const labels = new Set(Array.from({ length: intervals + 1 }, (_, index) =>
      Math.round(index * (points.length - 1) / intervals)));
    context.textBaseline = "top";
    for (const index of labels) {
      context.textAlign = points.length === 1 ? "center" :
        index === 0 ? "left" : index === points.length - 1 ? "right" : "center";
      context.fillText(points[index].date.slice(5), x(index), bottom + 8);
    }
    context.lineWidth = 2;
    context.lineJoin = "round";
    context.lineCap = "round";
    for (const track of tracks) {
      const { key } = track;
      context.strokeStyle = color(track.color);
      context.fillStyle = context.strokeStyle;
      context.setLineDash(track.dash);
      context.beginPath();
      let connected = false;
      const isolated = [];
      points.forEach((point, index) => {
        if (!Number.isFinite(point[key])) {
          connected = false;
          return;
        }
        if (connected) context.lineTo(x(index), y(point[key]));
        else {
          context.moveTo(x(index), y(point[key]));
          if (!Number.isFinite(points[index + 1]?.[key])) isolated.push(index);
        }
        connected = true;
      });
      context.stroke();
      context.setLineDash([]);
      for (const index of isolated) {
        context.beginPath();
        context.arc(x(index), y(points[index][key]), 2.5, 0, 2 * Math.PI);
        context.fill();
      }
    }
    pointer?.update({ context, points, tracks, left, right, top, bottom, x, y, describe });
    pointer?.paint();
  }

  function drawCharts() {
    drawChart(charts[0], comparison?.performance || []);
    drawChart(charts[1], comparison?.rolling || []);
  }

  function renderPair() {
    const industry = industries[state.industry];
    const benchmark = benchmarks[state.index];
    comparison = industry && benchmark && state.end >= 0 ?
      analytics.compare(combined, state.industry, state.index, state.end, state.window) : null;
    industrySelector.setSelected(industry?.code || "");
    indexSelector.setSelected(benchmark?.code || "");
    for (const button of rows.querySelectorAll("[data-index]")) {
      const selected = button.dataset.index === state.index;
      button.setAttribute("aria-pressed", String(selected));
      button.closest("tr").classList.toggle("is-selected", selected);
    }
    byId("current").textContent = formatRho(comparison?.current.correlation);
    byId("sample").textContent = comparison ? comparison.current.n + " / " + state.window : "—";
    byId("range").textContent = comparison?.start ? comparison.start + " 至 " + comparison.end : "暂无共同交易日数据";
    byId("industry-label").textContent = industry?.name || "行业";
    byId("index-label").textContent = benchmark?.name || "指数";
    byId("rolling-note").textContent = "每点回看 " + state.window + " 个交易日，未达门槛处断开。";
    const name = industry && benchmark ? industry.name + " 与 " + benchmark.name : "行业与指数";
    charts[0].canvas.setAttribute("aria-label", name + "累计收益");
    charts[1].canvas.setAttribute("aria-label", name + "滚动 Pearson 相关系数");
    for (const chart of charts) chart.pointer?.reset();
    drawCharts();
  }

  function updateScope() {
    combined = {
      dates, concepts: state.industry ? { ...benchmarks, [state.industry]: industries[state.industry] } : benchmarks
    };
    renderRanks();
    renderPair();
  }

  for (let index = dates.length - 1; index >= 0; index -= 1) {
    append(dateSelect, "option", dates[index]).value = String(index);
  }
  dateSelect.value = String(state.end);
  dateSelect.disabled = !dates.length;
  windowSelect.value = String(state.window);
  windowSelect.disabled = !dates.length;
  industrySelector.setDisabled(!Object.keys(industries).length);
  indexSelector.setDisabled(!Object.keys(benchmarks).length);
  byId("source").textContent = [industryData.source, marketData.source].filter(Boolean).join(" / ") || "暂无行情数据";
  dateSelect.addEventListener("change", () => {
    state.end = Number(dateSelect.value);
    updateScope();
  });
  windowSelect.addEventListener("change", () => {
    state.window = Number(windowSelect.value);
    updateScope();
  });
  rows.addEventListener("click", (event) => {
    const button = event.target.closest("[data-index]");
    if (!button) return;
    state.index = button.dataset.index;
    renderPair();
  });
  if (window.ResizeObserver) {
    const observer = new ResizeObserver(drawCharts);
    for (const chart of charts) observer.observe(chart.canvas);
  } else {
    window.addEventListener("resize", drawCharts);
    document.getElementById("factor-market-tab")?.addEventListener("click", () => requestAnimationFrame(drawCharts));
  }
  updateScope();
})();
