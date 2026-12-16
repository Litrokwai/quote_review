(() => {
  "use strict";

  const analytics = window.ConceptRelations;
  if (!analytics) return;

  function mountRelations({ kind, panelId, tabId, noun, defaultName, sourceNote }) {
    if (!document.getElementById(panelId)) return;
    const byId = (name) => document.getElementById(kind + "-relations-" + name);
    const source = document.getElementById(kind + "-daily-returns")?.textContent.trim();
    const data = source ? JSON.parse(source) : { source: "", dates: [], concepts: {} };

    const anchorInput = byId("anchor");
    const peerInput = byId("peer");
    const dateSelect = byId("date");
    const windowSelect = byId("window");
    const rows = byId("ranks");
    const pager = byId("rank-pagination");
    const pageSelect = byId("rank-page");
    const previousPage = byId("rank-prev");
    const nextPage = byId("rank-next");
    const legend = { anchor: byId("anchor-label"), peer: byId("peer-label") };
    const collator = new Intl.Collator("zh-CN");
    const coefficient = new Intl.NumberFormat("zh-CN", { minimumFractionDigits: 3, maximumFractionDigits: 3 });
    const move = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 2, signDisplay: "exceptZero" });
    const concepts = Object.entries(data.concepts).map(([code, record]) => ({
      code, name: record.name, label: record.name + " · " + code
    })).sort((a, b) => collator.compare(a.name, b.name) || a.code.localeCompare(b.code));
    const byCode = new Map(concepts.map((concept) => [concept.code, concept]));

    const preferred = concepts.find((concept) => concept.name === defaultName) || concepts[0];
    const state = { anchor: preferred?.code || "", peer: "", index: data.dates.length - 1, window: 20, rankPage: 0 };
    const ranksPerPage = 8;
    let ranked = [];
    let comparison = null;

    const anchorSelector = window.RelationsCombobox.attach({
      input: anchorInput, items: concepts,
      onSelect(code) {
        if (code === state.anchor) return;
        state.anchor = code;
        updateScope();
      },
    });
    const peerSelector = window.RelationsCombobox.attach({
      input: peerInput, items: concepts, getExcludedCode: () => state.anchor,
      onSelect(code) {
        state.peer = code;
        const rankIndex = ranked.findIndex((entry) => entry.code === code);
        if (rankIndex >= 0) state.rankPage = Math.floor(rankIndex / ranksPerPage);
        renderRanks();
        renderPair();
      },
    });
    const performancePointer = window.RelationsChartPointer.attach(byId("performance"), byId("performance-readout"), charts);
    const rollingPointer = window.RelationsChartPointer.attach(byId("rolling"), byId("rolling-readout"), charts);

    function append(parent, tag, content, className) {
      const node = document.createElement(tag);
      if (className) node.className = className;
      node.textContent = content;
      parent.appendChild(node);
      return node;
    }

    function formatCoefficient(value) {
      return Number.isFinite(value) ? coefficient.format(value === 0 ? 0 : value) : "—";
    }

    function formatMove(value) {
      return Number.isFinite(value) ? move.format(value) + "%" : "—";
    }

    function renderRankSelection() {
      for (const button of rows.querySelectorAll("[data-peer]")) {
        const selected = button.dataset.peer === state.peer;
        button.setAttribute("aria-pressed", String(selected));
        button.closest("tr").classList.toggle("is-selected", selected);
      }
    }

    function renderRanks() {
      rows.replaceChildren();
      const pageCount = Math.ceil(ranked.length / ranksPerPage);
      const first = state.rankPage * ranksPerPage;
      const last = Math.min(first + ranksPerPage, ranked.length);
      byId("rank-note").textContent = ranked.length ?
        "第 " + (first + 1) + "–" + last + " 名，共 " + ranked.length + " 个有效" + noun :
        "当前窗口暂无达到门槛的对照" + noun + "。";
      pager.hidden = pageCount <= 1;
      if (pageSelect.options.length !== pageCount) {
        pageSelect.replaceChildren();
        for (let index = 0; index < pageCount; index += 1) {
          append(pageSelect, "option", (index + 1) + " / " + pageCount + " 页").value = String(index);
        }
      }
      pageSelect.value = String(state.rankPage);
      previousPage.disabled = state.rankPage <= 0;
      nextPage.disabled = state.rankPage >= pageCount - 1;
      for (let index = first; index < last; index += 1) {
        const row = ranked[index];
        const tr = rows.insertRow();
        tr.insertCell().textContent = String(index + 1);
        const button = append(tr.insertCell(), "button", row.name);
        button.type = "button";
        button.dataset.peer = row.code;
        append(button, "span", row.code, "security-code");
        tr.insertCell().textContent = formatCoefficient(row.correlation);
        tr.insertCell().textContent = String(row.n);
      }
      renderRankSelection();
    }

    function hasPoints(points, tracks) {
      return points.some((point) => tracks.some((track) => Number.isFinite(point[track.key])));
    }

    function chartDomain(points, tracks) {
      const values = points.flatMap((point) => tracks.map((track) => point[track.key])).filter(Number.isFinite);
      const low = Math.min(0, ...values);
      const high = Math.max(0, ...values);
      const stepEstimate = Math.max(high - low, 1) / 4;
      const power = 10 ** Math.floor(Math.log10(stepEstimate));
      const step = [1, 2, 2.5, 5, 10].find((multiple) => multiple * power >= stepEstimate) * power;
      const bottom = Math.min(0, Math.floor(low / step));
      const top = Math.max(1, Math.ceil(high / step));
      return Array.from({ length: top - bottom + 1 }, (_, index) => (bottom + index) * step);
    }

    function drawChart(canvas, empty, points, tracks, isCorrelation, pointer, describe) {
      const hasData = hasPoints(points, tracks);
      canvas.hidden = !hasData;
      empty.hidden = hasData;
      if (!hasData) {
        pointer.update(null);
        return;
      }

      const { width, height } = canvas.getBoundingClientRect();
      if (width < 100 || height < 50) return;
      const ratio = window.devicePixelRatio || 1;
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
      const context = canvas.getContext("2d");
      if (!context) return;
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      const style = getComputedStyle(canvas);
      const color = (variable) => style.getPropertyValue(variable).trim();
      context.font = "11px " + style.fontFamily;
      const ticks = isCorrelation ? [-1, -.5, 0, .5, 1] : chartDomain(points, tracks);
      const max = ticks[ticks.length - 1];
      const min = ticks[0];
      const tickFormat = (value) => isCorrelation ? String(value) : formatMove(value);
      const left = 11 + Math.max(...ticks.map((value) => context.measureText(tickFormat(value)).width));
      const right = width - 12;
      const top = 11;
      const bottom = height - 27;
      const x = (index) => points.length === 1 ? (left + right) / 2 :
        left + index * (right - left) / (points.length - 1);
      const y = (value) => bottom - (value - min) * (bottom - top) / (max - min);

      context.fillStyle = color("--muted");
      context.textAlign = "right";
      context.textBaseline = "middle";
      for (const tick of ticks) {
        const Y = y(tick);
        context.strokeStyle = color(tick === 0 ? "--muted" : "--line");
        context.globalAlpha = tick === 0 ? .45 : 1;
        context.lineWidth = 1;
        context.beginPath();
        context.moveTo(left, Y);
        context.lineTo(right, Y);
        context.stroke();
        context.globalAlpha = 1;
        context.fillText(tickFormat(tick), left - 6, Y);
      }
      const intervals = width >= 440 ? 4 : 2;
      const indices = new Set(Array.from({ length: intervals + 1 }, (_, index) =>
        Math.round(index * (points.length - 1) / intervals)
      ));
      context.textBaseline = "top";
      for (const index of indices) {
        context.textAlign = points.length === 1 ? "center" :
          index === 0 ? "left" : index === points.length - 1 ? "right" : "center";
        context.fillText(points[index].date.slice(5), x(index), bottom + 9);
      }

      context.lineWidth = 2;
      context.lineCap = "round";
      context.lineJoin = "round";
      for (const track of tracks) {
        context.strokeStyle = color(track.color);
        context.fillStyle = context.strokeStyle;
        context.setLineDash(track.dash || []);
        context.beginPath();
        let previousValid = false;
        const isolated = [];
        points.forEach((point, index) => {
          const value = point[track.key];
          if (!Number.isFinite(value)) {
            previousValid = false;
            return;
          }
          if (previousValid) {
            context.lineTo(x(index), y(value));
          } else {
            context.moveTo(x(index), y(value));
            if (!Number.isFinite(points[index + 1]?.[track.key])) isolated.push(index);
          }
          previousValid = true;
        });
        context.stroke();
        context.setLineDash([]);
        for (const index of isolated) {
          context.beginPath();
          context.arc(x(index), y(points[index][track.key]), 2.5, 0, Math.PI * 2);
          context.fill();
        }
      }
      pointer.update({
        context, points, tracks, left, right, top, bottom, x, y, describe,
        formatValue: isCorrelation ? formatCoefficient : formatMove,
      });
      pointer.paint();
    }

    function charts() {
      drawChart(byId("performance"), byId("performance-empty"), comparison?.performance || [], [
        { key: "anchor", color: "--accent" }, { key: "peer", color: "--amber", dash: [5, 4] }
      ], false, performancePointer, (point) =>
        point.date + " · " + legend.anchor.textContent + " " + formatMove(point.anchor) +
        " · " + legend.peer.textContent + " " + formatMove(point.peer));
      drawChart(byId("rolling"), byId("rolling-empty"), comparison?.rolling || [], [
        { key: "correlation", color: "--accent" }
      ], true, rollingPointer, (point) =>
        point.date + " · Pearson " + formatCoefficient(point.correlation) +
        " · 有效日 " + point.n + " / " + state.window);
    }

    function renderPair() {
      const anchor = byCode.get(state.anchor);
      const peer = byCode.get(state.peer);
      anchorSelector.setSelected(state.anchor);
      peerSelector.setSelected(state.peer);
      performancePointer.reset();
      rollingPointer.reset();
      legend.anchor.textContent = anchor?.name || "观察" + noun;
      legend.peer.textContent = peer?.name || "对照" + noun;
      comparison = anchor && peer && state.index >= 0 ?
        analytics.compare(data, state.anchor, state.peer, state.index, state.window) : null;
      const current = comparison?.current;
      byId("current").textContent = formatCoefficient(current?.correlation);
      byId("sample").textContent = current ? current.n + " / " + state.window : "—";
      const firstDate = comparison?.start || data.dates[Math.max(0, state.index - state.window + 1)];
      const lastDate = comparison?.end || data.dates[state.index];
      byId("range").textContent = firstDate && lastDate ? firstDate + " 至 " + lastDate : "暂无交易日数据";
      const rollingDays = comparison?.rolling.length;
      byId("rolling-note").textContent = (rollingDays ? "最近 " + rollingDays + " 个交易日 · " : "") +
        "每点回看 " + state.window + " 日，未达门槛处断开。";
      const pair = anchor && peer ? anchor.name + " 与 " + peer.name : "两个" + noun;
      byId("performance").setAttribute("aria-label", pair + "累计收益曲线");
      byId("rolling").setAttribute("aria-label", pair + "滚动相关系数曲线");
      renderRankSelection();
      charts();
    }

    function updateScope() {
      state.rankPage = 0;
      ranked = state.anchor && state.index >= 0 ? analytics.rank(data, state.anchor, state.index, state.window)
        .filter((row) => Number.isFinite(row.correlation)) : [];
      if (!state.peer || state.peer === state.anchor) state.peer = ranked[0]?.code || "";
      renderRanks();
      renderPair();
    }


    for (let index = data.dates.length - 1; index >= 0; index -= 1) {
      append(dateSelect, "option", data.dates[index]).value = String(index);
    }
    dateSelect.value = String(state.index);
    windowSelect.value = String(state.window);
    dateSelect.disabled = !data.dates.length;
    anchorSelector.setDisabled(!concepts.length);
    peerSelector.setDisabled(concepts.length < 2);
    byId("source").textContent = data.source ? data.source + sourceNote : "暂无" + noun + "收益数据";
    function goToPage(index) {
      if (index < 0 || index >= Math.ceil(ranked.length / ranksPerPage)) return;
      state.rankPage = index;
      renderRanks();
    }

    previousPage.addEventListener("click", () => goToPage(state.rankPage - 1));
    nextPage.addEventListener("click", () => goToPage(state.rankPage + 1));
    pageSelect.addEventListener("change", () => goToPage(Number(pageSelect.value)));
    dateSelect.addEventListener("change", () => {
      state.index = Number(dateSelect.value);
      updateScope();
    });
    windowSelect.addEventListener("change", () => {
      state.window = Number(windowSelect.value);
      updateScope();
    });
    rows.addEventListener("click", (event) => {
      const button = event.target.closest("[data-peer]");
      if (!button) return;
      state.peer = button.dataset.peer;
      renderPair();
    });
    if (window.ResizeObserver) {
      const observer = new ResizeObserver(charts);
      observer.observe(byId("performance"));
      observer.observe(byId("rolling"));
    } else {
      window.addEventListener("resize", charts);
      document.getElementById(tabId)?.addEventListener("click", () => requestAnimationFrame(charts));
    }
    updateScope();
  }

  mountRelations({
    kind: "concept", panelId: "factor-concepts-panel", tabId: "factor-concepts-tab", noun: "概念",
    defaultName: "人工智能", sourceNote: ""
  });
  mountRelations({
    kind: "industry", panelId: "factor-industries-panel", tabId: "factor-industries-tab", noun: "行业",
    defaultName: "电子", sourceNote: ""
  });
})();
