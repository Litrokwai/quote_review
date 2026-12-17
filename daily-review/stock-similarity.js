(() => {
  "use strict";

  const byId = (name) => document.getElementById("stock-similarity-" + name);
  const source = byId("data");
  const analytics = window.ConceptRelations;
  if (!source || !byId("view") || !analytics) return;

  const { dates, stocks, returns, history = {}, industryHistory = {}, conceptTags = {} } = JSON.parse(source.textContent);
  for (const [symbol, changes] of Object.entries(history)) {
    for (const [index, change] of Object.entries(changes)) returns[symbol][index] ??= change;
  }
  const barsSource = byId("bars-data");
  const bars = barsSource ? JSON.parse(barsSource.textContent).bars : {};
  const dateIndex = new Map(dates.map((day, index) => [day, index]));
  const symbols = Object.keys(returns).filter((symbol) => Object.hasOwn(stocks, symbol)).sort();
  const items = symbols.map((code) => ({ code, name: stocks[code][0] || code, initials: stocks[code][1] || "" }));
  const labels = new Map(items.map(({ code, name }) => [code, name + " · " + code]));
  const concepts = Object.fromEntries(items.map(({ code, name }) => [code, { name, returns: returns[code] }]));
  const dataset = { dates, concepts };
  const dateSelect = byId("date");
  const periodSelect = byId("window");
  const reviewDate = document.getElementById("review-date");
  const rows = byId("ranks");
  const pagination = byId("pagination");
  const pageSelect = byId("page");
  const previousPage = byId("prev");
  const nextPage = byId("next");
  const chart = byId("chart");
  const readout = byId("readout");
  const priceModeButton = byId("mode-price");
  const relativeModeButton = byId("mode-relative");
  const averageToggle = byId("ma");
  const resetButton = byId("reset");
  const chartCaption = byId("chart-caption");
  const averagePeriods = [5, 10, 20];
  const decimals = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 2 });
  const coefficientFormat = new Intl.NumberFormat("zh-CN", { minimumFractionDigits: 3, maximumFractionDigits: 3 });
  const percentFormat = new Intl.NumberFormat("zh-CN", { style: "percent", maximumFractionDigits: 1 });
  const dailyChangeFormat = new Intl.NumberFormat("zh-CN", {
    style: "percent", minimumFractionDigits: 2, maximumFractionDigits: 2, signDisplay: "exceptZero",
  });
  const state = { anchor: "", peer: "", index: dates.length - 1, period: 60, page: 0, chartMode: "candles", showAverages: true };
  const windows = [20, 60, 120];
  const pageSize = 15;
  let ranked = [];
  let points = [];
  let normalizedStart = -1;

  const anchorPicker = window.RelationsCombobox.attach({
    input: byId("anchor"),
    items: items.map(({code, name, initials}) => ({code, name: [name, initials].filter(Boolean).join(" "), label: name + " · " + code})),
    onSelect(symbol) {
      if (state.anchor === symbol) return;
      state.anchor = symbol;
      state.peer = "";
      updateScope();
    },
  });
  const peerPicker = window.RelationsCombobox.attach({
    input: byId("peer"),
    items: items.map(({code, name, initials}) => ({code, name: [name, initials].filter(Boolean).join(" "), label: name + " · " + code})),
    getExcludedCode: () => state.anchor,
    onSelect(symbol) {
      state.peer = symbol;
      renderPair();
    },
  });
  const chartPointer = window.RelationsChartPointer.attach(chart, readout, drawChart);

  function append(parent, tag, value) {
    const node = document.createElement(tag);
    node.textContent = value;
    parent.append(node);
    return node;
  }

  function hasReturn(symbol) {
    return Number.isFinite(returns[symbol]?.[state.index]);
  }

  function renderDailyChange(node, value) {
    const hasValue = Number.isFinite(value);
    node.textContent = hasValue ? dailyChangeFormat.format(value / 100) : "—";
    node.classList.toggle("move-up", hasValue && value > 0);
    node.classList.toggle("move-down", hasValue && value < 0);
  }

  function pickDate(day) {
    if (!day) return;
    const index = dateIndex.get(day) ?? dates.findLastIndex((item) => item <= day);
    if (index < 0) return;
    state.index = index;
    if (state.period > index + 1) {
      state.period = windows.findLast((period) => period <= index + 1) ?? windows[0];
    }
  }

  function updateDates() {
    for (const option of periodSelect.options) option.disabled = Number(option.value) > state.index + 1;
    periodSelect.disabled = state.index + 1 < windows[0];
    periodSelect.value = String(state.period);
    dateSelect.replaceChildren();
    for (let index = dates.length - 1; index >= windows[0] - 1; index -= 1) {
      dateSelect.add(new Option(dates[index], dates[index]));
    }
    if (state.index >= 0 && state.index < windows[0] - 1) {
      dateSelect.add(new Option(dates[state.index] + "（历史不足）", dates[state.index]));
    }
    dateSelect.disabled = !dateSelect.options.length;
    dateSelect.value = dates[state.index] || "";
  }

  function updateScope() {
    state.page = 0;
    updateDates();
    const available = state.index >= state.period - 1;
    const active = symbols.filter(symbol => hasReturn(symbol) && history[symbol]?.[state.index] == null);
    const minimum = Math.ceil(state.period * .8);
    byId("coverage").textContent = dates.length ?
      "沪深主板 · " + active.length.toLocaleString("zh-CN") + " 只在截至日有有效收益 · 至少配对 " + minimum + " 日" :
      "暂无沪深主板收益数据";
    anchorPicker.setDisabled(!symbols.length);
    peerPicker.setDisabled(!symbols.length);
    anchorPicker.setSelected(state.anchor);

    if (!available) {
      byId("status").textContent = "所选日期的历史行情不足 " + state.period + " 个交易日。";
    } else if (state.anchor && !hasReturn(state.anchor)) {
      byId("status").textContent = "观察个股在所选截至日缺少有效收益，请切换日期或个股。";
    } else {
      const first = state.index - state.period + 1;
      const restored = Object.keys(history[state.anchor] || {}).filter(i => i >= first && i <= state.index).length;
      const valid = returns[state.anchor]?.slice(first, state.index + 1).filter(Number.isFinite).length;
      byId("status").textContent = restored ?
        `观察股按证券代码衔接 · 有效收益 ${valid}/${state.period} 日 · 含股票池外成交 ${restored} 日` : "";
    }
    ranked = available && hasReturn(state.anchor) ?
      analytics.rank({ dates, concepts: Object.fromEntries([...active, state.anchor].map((symbol) => [symbol, concepts[symbol]])) },
        state.anchor, state.index, state.period).filter((record) => record.correlation > 0) : [];
    if (!state.peer) state.peer = ranked[0]?.code || "";
    updatePagination();
    renderRanks();
    renderPair();
  }

  function updatePagination() {
    const totalPages = Math.ceil(ranked.length / pageSize);
    pagination.hidden = totalPages <= 1;
    pageSelect.replaceChildren();
    for (let page = 0; page < totalPages; page += 1) {
      pageSelect.add(new Option("第 " + (page + 1) + " / " + totalPages + " 页", String(page)));
    }
  }

  function setRankPage(page) {
    if (!Number.isInteger(page) || page < 0 || page >= pageSelect.options.length || page === state.page) return;
    state.page = page;
    renderRanks();
  }

  function renderRanks() {
    rows.replaceChildren();
    const start = state.page * pageSize;
    const visible = ranked.slice(start, start + pageSize);
    const total = ranked.length.toLocaleString("zh-CN");
    byId("rank-note").textContent = visible.length ?
      "第 " + (start + 1) + "–" + (start + visible.length) + " 名，共 " + total + " 只正相关个股" :
      "当前条件下暂无正相关个股";
    pageSelect.value = String(state.page);
    previousPage.disabled = state.page === 0;
    nextPage.disabled = state.page + 1 >= pageSelect.options.length;
    for (const [index, entry] of visible.entries()) {
      const row = rows.insertRow();
      row.insertCell().textContent = String(start + index + 1);
      const button = append(row.insertCell(), "button", entry.name);
      button.type = "button";
      button.dataset.peer = entry.code;
      const selected = entry.code === state.peer;
      button.setAttribute("aria-pressed", String(selected));
      row.classList.toggle("is-selected", selected);
      const sector = industryHistory[entry.code]?.findLast(([position]) => position <= state.index)?.[1];
      const conceptCode = conceptTags.byDate?.[dates[state.index]]?.[entry.code];
      const concept = conceptTags.names?.[conceptCode];
      const metadata = append(button, "small", "");
      append(metadata, "span", entry.code).className = "similarity-stock-code";
      if (sector) {
        const label = append(metadata, "span", sector);
        label.className = "similarity-stock-tag";
        label.title = "申万一级行业";
      }
      if (concept) {
        const label = append(metadata, "span", concept);
        label.className = "similarity-stock-tag";
        label.title = "近 60 个交易日走势最相似的财联社概念";
      }
      renderDailyChange(row.insertCell(), returns[entry.code]?.[state.index]);
      row.insertCell().textContent = coefficientFormat.format(entry.correlation);
      row.insertCell().textContent = String(entry.n);
    }
    if (!visible.length) {
      const cell = rows.insertRow().insertCell();
      cell.colSpan = 5;
      cell.className = "empty-cell";
      cell.textContent = "暂无排名";
    }
  }

  function directionRatio(start, end) {
    let checked = 0;
    let matched = 0;
    const anchor = returns[state.anchor];
    const peer = returns[state.peer];
    for (let index = start; index <= end; index += 1) {
      const left = anchor[index];
      const right = peer[index];
      if (!Number.isFinite(left) || !Number.isFinite(right)) continue;
      checked += 1;
      if ((left > 0 && right > 0) || (left < 0 && right < 0)) matched += 1;
    }
    return checked ? matched / checked : null;
  }

  function renderPair() {
    peerPicker.setSelected(state.peer);
    for (const button of rows.querySelectorAll("button[data-peer]")) {
      const selected = button.dataset.peer === state.peer;
      button.setAttribute("aria-pressed", String(selected));
      button.closest("tr").classList.toggle("is-selected", selected);
    }

    const start = Math.max(0, state.index - state.period + 1);
    const usable = state.index >= state.period - 1 && hasReturn(state.anchor) && hasReturn(state.peer);
    const comparison = usable ? analytics.compare(dataset, state.anchor, state.peer, state.index, state.period) : null;
    const current = comparison?.current;
    const valid = Number.isFinite(current?.correlation);
    byId("range").textContent = dates[state.index] ?
      dates[start] + " 至 " + dates[state.index] + " · 日线复权价格" : "";
    byId("coefficient").textContent = valid ? coefficientFormat.format(current.correlation) : "—";
    byId("sample").textContent = current ? current.n + " / " + state.period : "—";
    const match = valid ? directionRatio(start, state.index) : null;
    byId("direction").textContent = match === null ? "—" : percentFormat.format(match);
    let metricStatus = "";
    if (comparison && !valid) {
      metricStatus = "合格配对日不足，或其中一只股票在配对日内没有收益波动。";
    } else if (state.peer && !hasReturn(state.peer)) {
      metricStatus = "对照个股在所选截至日缺少有效收益。";
    }
    byId("metric-status").textContent = metricStatus;
    const anchor = chartBars(state.anchor, start, state.index);
    const peer = chartBars(state.peer, start, state.index);
    points = dates.slice(start, state.index + 1).map((date, offset) => ({
      date, anchor: anchor[offset], peer: peer[offset],
    }));
    normalizedStart = points.findIndex((point) => point.anchor && point.peer);
    const hasBars = points.some((point) => point.anchor || point.peer);
    byId("legend").hidden = !hasBars;
    byId("anchor-label").textContent = labels.get(state.anchor) || "未选择";
    byId("peer-label").textContent = labels.get(state.peer) || "未选择";
    chart.hidden = !hasBars;
    byId("empty").hidden = hasBars;
    chartPointer.reset();
    renderChartMode();
  }

  function validBar(bar) {
    if (!Array.isArray(bar)) return null;
    const [open, high, low, close, volume] = bar;
    if (![open, high, low, close].every((price) => Number.isFinite(price) && price > 0)) return null;
    if (low > Math.min(open, close) || high < Math.max(open, close)) return null;
    return { open, high, low, close, volume: Number.isFinite(volume) && volume >= 0 ? volume : null };
  }

  function chartBars(symbol, start, end) {
    const result = [];
    const closes = [];
    for (let index = 0; index <= end; index += 1) {
      const bar = validBar(bars[symbol]?.[index]);
      if (!bar) {
        if (index >= start) result.push(null);
        continue;
      }
      closes.push(bar.close);
      if (closes.length > averagePeriods.at(-1)) closes.shift();
      if (index < start) continue;
      bar.averages = averagePeriods.map((period) => closes.length >= period ?
        closes.slice(-period).reduce((sum, close) => sum + close, 0) / period : null);
      result.push(bar);
    }
    return result;
  }

  function domainTicks(low, high, minimumStep, intervals = 3) {
    const natural = Math.max((high - low) / intervals, minimumStep);
    const scale = 10 ** Math.floor(Math.log10(natural));
    const step = ([1, 2, 2.5, 5, 10].find((candidate) => candidate * scale >= natural) ?? 10) * scale;
    const first = Math.floor(low / step);
    const last = Math.max(first + 1, Math.ceil(high / step));
    return Array.from({ length: last - first + 1 }, (_, index) => step * (first + index));
  }

  function candleTicks(values) {
    if (!values.length) return [];
    const lows = values.map((bar) => bar.low);
    const highs = values.map((bar) => bar.high);
    if (state.showAverages) {
      const averages = values.flatMap((bar) => bar.averages).filter(Number.isFinite);
      lows.push(...averages);
      highs.push(...averages);
    }
    return domainTicks(Math.min(...lows), Math.max(...highs), .01);
  }

  function formatVolume(value) {
    if (value === null) return "—";
    if (value >= 1e8) return decimals.format(value / 1e8) + " 亿股";
    if (value >= 1e4) return decimals.format(value / 1e4) + " 万股";
    return decimals.format(value) + " 股";
  }

  function renderCursorQuotes(point) {
    const date = byId("cursor-date");
    date.hidden = !point;
    date.dateTime = point?.date || "";
    date.textContent = date.dateTime;
    const cursorIndex = dateIndex.get(point?.date);
    for (const key of ["anchor", "peer"]) {
      const bar = point?.[key];
      const close = bar ? decimals.format(bar.close) + " 元" : "—";
      byId(key + "-close").textContent = "收盘 " + close;
      renderDailyChange(byId(key + "-change"), returns[state[key]]?.[cursorIndex]);
      const quote = byId(key + "-quote");
      if (quote) {
        quote.textContent = bar ?
          "开盘 " + decimals.format(bar.open) + " · 最高 " + decimals.format(bar.high) +
          " · 最低 " + decimals.format(bar.low) + " · 成交量 " + formatVolume(bar.volume) :
          "开盘 — · 最高 — · 最低 — · 成交量 —";
      }
    }
  }

  function renderChartMode() {
    const normalized = state.chartMode === "normalized";
    priceModeButton?.setAttribute("aria-pressed", String(!normalized));
    relativeModeButton?.setAttribute("aria-pressed", String(normalized));
    if (averageToggle) {
      averageToggle.setAttribute("aria-pressed", String(state.showAverages && !normalized));
      averageToggle.disabled = normalized;
    }
    if (resetButton) resetButton.disabled = chart.hidden;
    if (chartCaption) {
      chartCaption.textContent = normalized ?
        (normalizedStart < 0 ? "所选区间内两股没有共同的有效收盘日" :
          points[normalizedStart].date + " 为共同基准日，两股收盘价各以 100 起算") :
        "两股日 K 线各用独立复权价格刻度，成交量共用刻度";
    }
    chart.setAttribute("aria-label", normalized ?
      "归一化收盘价对比，下方为两股成交量" :
      "观察股日 K 线、对照股日 K 线和两股成交量");
    drawChart();
  }

  function drawChart() {
    if (chart.hidden) {
      chartPointer.update(null);
      renderCursorQuotes(chartPointer.paint());
      return;
    }
    const { width, height } = chart.getBoundingClientRect();
    if (width < 100 || height < 50) return;
    const ratio = window.devicePixelRatio || 1;
    chart.width = Math.round(width * ratio);
    chart.height = Math.round(height * ratio);
    const context = chart.getContext("2d");
    if (!context) return;
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    const style = getComputedStyle(chart);
    const color = (variable) => style.getPropertyValue(variable).trim();
    context.font = "11px " + style.fontFamily;
    const anchorBars = points.map((point) => point.anchor).filter(Boolean);
    const peerBars = points.map((point) => point.peer).filter(Boolean);
    const volumes = [...anchorBars, ...peerBars].map((bar) => bar.volume).filter(Number.isFinite);
    const normalized = state.chartMode === "normalized";
    const ink = {
      up: color("--up") || "#f48c91",
      down: color("--down") || "#67cfaa",
      flat: color("--muted") || "#84989f",
      grid: color("--line") || "#2a3a48",
      text: color("--text") || "#dce5ee",
      anchor: color("--accent") || "#55d5df",
      peer: color("--amber") || "#e7bf7f",
      averages: ["#e8c988", "#8fc9f4", "#c8a2ed"],
    };
    const top = 8;
    const bottom = height - 24;
    const volumeTop = bottom - Math.max(72, Math.round(height * .22));
    const midpoint = (top + volumeTop) / 2;
    const priceText = (value) => decimals.format(value);
    const normalizedValues = (key) => {
      const base = points[normalizedStart]?.[key]?.close;
      return points.map((point, index) =>
        base && index >= normalizedStart && point[key] ? point[key].close / base * 100 : null);
    };
    const normAnchor = normalized ? normalizedValues("anchor") : [];
    const normPeer = normalized ? normalizedValues("peer") : [];
    const normValues = [...normAnchor, ...normPeer].filter(Number.isFinite);
    const panels = normalized ? [{
      key: "normalized", label: "归一化收盘价", top, bottom: volumeTop - 5,
      ticks: normValues.length ? domainTicks(Math.min(...normValues), Math.max(...normValues), .1, 5) : [],
      format: priceText,
    }] : [
      { key: "anchor", label: "观察股日 K · 元", top, bottom: midpoint - 3, ticks: candleTicks(anchorBars), format: priceText },
      { key: "peer", label: "对照股日 K · 元", top: midpoint + 3, bottom: volumeTop - 5, ticks: candleTicks(peerBars), format: priceText },
    ];
    panels.push({
      key: "volume", label: "成交量", top: volumeTop, bottom,
      ticks: volumes.length ? domainTicks(0, Math.max(1, ...volumes), 1, 2) : [],
      format: formatVolume,
    });
    const tickLabelWidths = panels.flatMap(({ ticks, format }) =>
      ticks.map((tick) => context.measureText(format(tick)).width));
    const left = 12;
    const right = width - 13 - Math.max(38, ...tickLabelWidths);
    const slotWidth = (right - left) / points.length;
    const x = (index) => left + (index + .5) * slotWidth;
    const intervals = width >= 560 ? 6 : width >= 400 ? 4 : 2;
    const tickSlots = Array.from(new Set(Array.from({ length: intervals + 1 }, (_, index) =>
      Math.round((points.length - 1) * index / intervals))));

    function drawGuide(x1, y1, x2, y2, shade) {
      context.strokeStyle = shade;
      context.beginPath();
      context.moveTo(x1, y1);
      context.lineTo(x2, y2);
      context.stroke();
    }

    function drawLine(values, y, shade, dashed = false) {
      let last = null;
      context.strokeStyle = shade;
      context.fillStyle = shade;
      context.lineWidth = 1.3;
      context.setLineDash(dashed ? [4, 3] : []);
      context.beginPath();
      for (const [index, value] of values.entries()) {
        if (!Number.isFinite(value)) {
          last = null;
          continue;
        }
        const position = x(index);
        const level = y(value);
        if (last === null) {
          context.moveTo(position, level);
          if (!Number.isFinite(values[index + 1])) {
            context.fillRect(position - 1, level - 1, 2, 2);
          }
        } else {
          context.lineTo(position, level);
        }
        last = value;
      }
      context.stroke();
      context.setLineDash([]);
      context.lineWidth = 1;
    }

    function drawPaneHeading(panel) {
      context.textAlign = "left";
      context.textBaseline = "top";
      context.fillStyle = ink.text;
      context.fillText(panel.label, left, panel.top + 2);
      let labels = [];
      if (panel.key === "normalized" || panel.key === "volume") {
        labels = [["观察股", ink.anchor], ["对照股", ink.peer]];
      } else if (state.showAverages) {
        labels = averagePeriods.map((period, index) => ["MA" + period, ink.averages[index]]);
      }
      let start = left + context.measureText(panel.label).width + 11;
      for (const [label, shade] of labels) {
        context.fillStyle = shade;
        context.fillText(label, start, panel.top + 2);
        start += context.measureText(label).width + 9;
      }
    }

    const candleWidth = Math.max(.75, Math.min(16, slotWidth * .66));
    const volumeWidth = Math.min(8, slotWidth * .34);
    const volumeOffset = volumeWidth / 2 + Math.min(1, slotWidth * .06);
    for (const panel of panels) {
      const plotTop = panel.top + 21;
      drawPaneHeading(panel);
      if (!panel.ticks.length) {
        context.fillStyle = ink.flat;
        const missing = panel.key === "normalized" ? "没有共同基准日" :
          panel.key === "peer" && !state.peer ? "未选择对照个股" : "所选区间暂无数据";
        context.fillText(missing, left, plotTop + 4);
        continue;
      }
      const min = panel.ticks[0];
      const max = panel.ticks.at(-1);
      const y = (value) => panel.bottom - (value - min) * (panel.bottom - plotTop) / (max - min);
      context.fillStyle = ink.flat;
      context.textAlign = "left";
      context.textBaseline = "middle";
      for (const index of tickSlots) drawGuide(x(index), plotTop, x(index), panel.bottom, ink.grid);
      for (const tick of panel.ticks) {
        const level = y(tick);
        drawGuide(left, level, right, level, ink.grid);
        context.fillText(panel.format(tick), right + 6, level);
      }
      drawGuide(right, plotTop, right, panel.bottom, ink.grid);
      if (panel.key === "normalized") {
        context.setLineDash([2, 3]);
        drawGuide(left, y(100), right, y(100), ink.flat);
        context.setLineDash([]);
        drawLine(normAnchor, y, ink.anchor);
        drawLine(normPeer, y, ink.peer, true);
        continue;
      }
      for (const [index, point] of points.entries()) {
        if (panel.key === "volume") {
          for (const [key, offset] of [["anchor", -volumeOffset], ["peer", volumeOffset]]) {
            const volume = point[key]?.volume;
            if (!(volume > 0)) continue;
            const volumeY = y(volume);
            context.fillStyle = ink[key];
            context.fillRect(x(index) + offset - volumeWidth / 2, volumeY,
              volumeWidth, Math.max(1, panel.bottom - volumeY));
          }
          continue;
        }
        const bar = point[panel.key];
        if (!bar) continue;
        const position = x(index);
        const shade = bar.close > bar.open ? ink.up : bar.close < bar.open ? ink.down : ink.flat;
        context.fillStyle = shade;
        drawGuide(position, y(bar.high), position, y(bar.low), shade);
        const openY = y(bar.open), closeY = y(bar.close);
        context.fillRect(position - candleWidth / 2, Math.min(openY, closeY),
          candleWidth, Math.max(1, Math.abs(openY - closeY)));
      }
      if (state.showAverages && panel.key !== "volume") {
        for (const [index, shade] of ink.averages.entries()) {
          const values = points.map((point) => point[panel.key]?.averages[index] ?? null);
          drawLine(values, y, shade);
        }
      }
    }
    context.fillStyle = ink.flat;
    context.textBaseline = "top";
    for (const index of tickSlots) {
      context.textAlign = points.length === 1 ? "center" : index === 0 ? "left" : index === points.length - 1 ? "right" : "center";
      context.fillText(points[index].date.slice(5), x(index), bottom + 8);
    }
    const volumeText = ({ anchor, peer }) => "观察股成交量 " + formatVolume(anchor?.volume ?? null) +
      " · 对照股成交量 " + formatVolume(peer?.volume ?? null);
    chartPointer.update({
      context, points, tracks: [], left, right, top, bottom, x,
      idleText: volumeText(points.at(-1)),
      describe: volumeText,
    });
    renderCursorQuotes(chartPointer.paint() || points.at(-1));
  }

  rows.addEventListener("click", (event) => {
    const button = event.target.closest("button[data-peer]");
    if (!button) return;
    state.peer = button.dataset.peer;
    renderPair();
  });
  previousPage.addEventListener("click", () => setRankPage(state.page - 1));
  nextPage.addEventListener("click", () => setRankPage(state.page + 1));
  pageSelect.addEventListener("change", () => setRankPage(Number(pageSelect.value)));
  dateSelect.addEventListener("change", () => {
    pickDate(dateSelect.value);
    updateScope();
  });
  periodSelect.addEventListener("change", () => {
    state.period = Number(periodSelect.value);
    updateScope();
  });
  priceModeButton?.addEventListener("click", () => {
    state.chartMode = "candles";
    renderChartMode();
  });
  relativeModeButton?.addEventListener("click", () => {
    state.chartMode = "normalized";
    renderChartMode();
  });
  averageToggle?.addEventListener("click", () => {
    state.showAverages = !state.showAverages;
    renderChartMode();
  });
  resetButton?.addEventListener("click", () => chartPointer.reset());
  document.addEventListener("review-date-updated", () => {
    pickDate(reviewDate?.value);
    updateScope();
  });
  document.addEventListener("quote-review:open-similarity", (event) => {
    const { symbol, date } = event.detail || {};
    pickDate(date);
    if (labels.has(symbol)) {
      state.anchor = symbol;
      state.peer = "";
    }
    updateScope();
  });
  new ResizeObserver(drawChart).observe(chart);

  if (dates.length < state.period) {
    state.period = windows.findLast((period) => period <= dates.length) ?? windows[0];
  }
  pickDate(reviewDate?.value);
  state.anchor = hasReturn("000001.SZ") ? "000001.SZ" : symbols.find(hasReturn) || symbols[0] || "";
  updateScope();
})();
