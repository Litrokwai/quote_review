(() => {
  "use strict";

  const byId = (name) => document.getElementById("daily-limit-concepts-" + name);
  const dateSelect = document.getElementById("review-date");
  const scope = byId("scope");
  const search = byId("search");
  const source = byId("data");
  if (!dateSelect || !scope || !source) return;

  const data = JSON.parse(source.textContent);
  const rankRows = byId("rank-rows");
  const stockRows = byId("stock-rows");
  const sortTimeButton = byId("sort-time");
  const reset = byId("reset");
  const { normalizeSealTime } = window.QuoteReviewData;
  const count = new Intl.NumberFormat("zh-CN");
  const percent = new Intl.NumberFormat("zh-CN", { style: "percent", maximumFractionDigits: 1 });
  const rho = new Intl.NumberFormat("zh-CN", { minimumFractionDigits: 3, maximumFractionDigits: 3 });
  const topCount = data.topCount;
  let day = "";
  let dayRecord = null;
  let scopedStocks = [];
  let activeConcept = "";
  let rankedConcepts = new Map();
  let sealTimeAscending = true;

  function append(parent, tag, value, className) {
    const node = document.createElement(tag);
    node.textContent = value;
    if (className) node.className = className;
    parent.append(node);
    return node;
  }

  function showEmpty(rows, columns, message) {
    const cell = rows.insertRow().insertCell();
    cell.colSpan = columns;
    cell.className = "daily-limit-concepts-empty";
    cell.textContent = message;
  }

  function rankConcepts(stocks) {
    const counts = new Map();
    for (const stock of stocks) {
      const counted = new Set();
      for (const [rank, item] of stock.results.slice(0, topCount).entries()) {
        if (counted.has(item.code)) continue;
        counted.add(item.code);
        if (!counts.has(item.code)) {
          counts.set(item.code, { code: item.code, name: item.name || item.code, first: 0, top: 0 });
        }
        const tally = counts.get(item.code);
        tally.top += 1;
        if (rank === 0) tally.first += 1;
      }
    }
    return [...counts.values()].sort((a, b) => b.top - a.top || b.first - a.first || a.code.localeCompare(b.code));
  }

  function renderRank(ranking) {
    rankRows.replaceChildren();
    if (!ranking.length) {
      showEmpty(rankRows, 5, dayRecord ? "当前范围内暂无符合条件的概念。" : "该交易日暂无统计数据。");
      return;
    }
    for (const [index, item] of ranking.entries()) {
      const row = rankRows.insertRow();
      row.insertCell().textContent = count.format(index + 1);
      const button = append(row.insertCell(), "button", item.name, "daily-limit-concept-filter");
      button.type = "button";
      button.dataset.concept = item.code;
      button.setAttribute("aria-pressed", "false");
      row.insertCell().textContent = count.format(item.first);
      row.insertCell().textContent = count.format(item.top);
      row.insertCell().textContent = percent.format(item.top / scopedStocks.length);
    }
  }

  function renderStock(stock) {
    const row = stockRows.insertRow();
    const heading = append(row, "th", "");
    heading.scope = "row";
    const button = append(heading, "button", "", "review-stock-link");
    button.type = "button";
    button.dataset.symbol = stock.symbol;
    if (stock.name) append(button, "span", stock.name, "security-name");
    append(button, "span", stock.symbol, "security-code");

    const status = row.insertCell();
    append(status, "span", stock.sealed ? "收盘涨停" : "触板未封", "daily-limit-concept-status");
    if (stock.firstSealTime) {
      const time = append(status, "small", "首次封板 " + stock.firstSealTime, "daily-limit-concept-time");
      time.title = "首次封板时间";
    }

    const concepts = row.insertCell();
    if (!stock.results.length) {
      concepts.className = "daily-limit-concepts-empty";
      concepts.textContent = stock.conceptCount ?
        "无达到样本要求的正相关概念" : "暂无当日财联社概念归属";
      return;
    }
    const list = append(concepts, "ol", "", "daily-limit-concept-tags");
    for (const [position, item] of stock.results.slice(0, topCount).entries()) {
      const chip = append(list, "li", "", "daily-limit-concept-chip");
      if (item.code === activeConcept) chip.classList.add("is-selected");
      append(chip, "span", "#" + (position + 1), "daily-limit-concept-position");
      append(chip, "span", item.name || item.code);
      append(chip, "span", "ρ " + rho.format(item.correlation), "daily-limit-concept-rho");
      chip.title = "有效配对 " + count.format(item.paired) + " / " + count.format(data.window) + " 日";
    }
  }

  function filterStocks() {
    const query = search?.value.trim().toLocaleLowerCase("zh-CN") || "";
    const matches = (value) => String(value ?? "").toLocaleLowerCase("zh-CN").includes(query);
    return scopedStocks.filter((stock) => {
      const results = stock.results.slice(0, topCount);
      if (activeConcept && !results.some((item) => item.code === activeConcept)) return false;
      return !query || matches(stock.symbol) || matches(stock.name) ||
        results.some((item) => matches(item.name) || matches(item.code));
    });
  }

  function compareSealTime(left, right) {
    const leftTime = left.firstSealTime;
    const rightTime = right.firstSealTime;
    if (leftTime === rightTime) return left.symbol.localeCompare(right.symbol);
    if (!leftTime) return 1;
    if (!rightTime) return -1;
    return sealTimeAscending ? leftTime.localeCompare(rightTime) : rightTime.localeCompare(leftTime);
  }

  function updateStockFilter() {
    const filtered = filterStocks().sort(compareSealTime);
    const selected = rankedConcepts.get(activeConcept);
    for (const button of rankRows.querySelectorAll("button[data-concept]")) {
      const pressed = button.dataset.concept === activeConcept;
      button.setAttribute("aria-pressed", String(pressed));
      button.closest("tr").classList.toggle("is-selected", pressed);
    }
    reset.hidden = !selected && !search?.value.trim();
    byId("filter-summary").textContent = selected ?
      selected.name + " · " + count.format(filtered.length) + " 只个股" :
      search?.value.trim() ? "搜索命中 " + count.format(filtered.length) + " 只" : "";
    stockRows.replaceChildren();
    if (filtered.length) {
      for (const stock of filtered) renderStock(stock);
    } else if (!dayRecord) {
      showEmpty(stockRows, 3, "该交易日暂无可用的个股与概念配对数据。");
    } else if (!scopedStocks.length) {
      showEmpty(stockRows, 3, "当前范围内暂无涨停标的。");
    } else {
      showEmpty(stockRows, 3, "暂无符合筛选条件的个股。");
    }
  }

  function render() {
    day = dateSelect.value || data.latest || "";
    dayRecord = data.days?.[day];
    scopedStocks = (dayRecord?.rows || [])
      .filter((stock) => scope.value !== "sealed" || stock.sealed)
      .map((stock) => ({ ...stock, firstSealTime: normalizeSealTime(stock.firstSealTime) }));
    const assigned = scopedStocks.filter((stock) => stock.results.length).length;
    const ranking = rankConcepts(scopedStocks);
    rankedConcepts = new Map(ranking.map((item) => [item.code, item]));
    if (!rankedConcepts.has(activeConcept)) activeConcept = "";
    if (search) search.disabled = !scopedStocks.length;
    byId("stock-count").textContent = dayRecord ? count.format(scopedStocks.length) : "—";
    byId("assigned-count").textContent = dayRecord ? count.format(assigned) : "—";
    byId("concept-count").textContent = dayRecord ? count.format(ranking.length) : "—";
    byId("status").textContent = dayRecord ?
      (dayRecord.start ? dayRecord.start + " 至 " + day + " · " : day + " · ") +
        "近 " + count.format(data.window) + " 个交易日，至少配对 " + count.format(data.minPairs) + " 日" :
      (day ? day + " 暂无概念相似度数据" : "暂无概念相似度数据");
    renderRank(ranking);
    updateStockFilter();
  }

  rankRows.addEventListener("click", (event) => {
    const button = event.target.closest("button[data-concept]");
    if (!button) return;
    const clicked = button.dataset.concept;
    activeConcept = activeConcept === clicked ? "" : clicked;
    updateStockFilter();
  });
  stockRows.addEventListener("click", (event) => {
    const button = event.target.closest("button[data-symbol]");
    if (!button) return;
    document.dispatchEvent(new CustomEvent("quote-review:open-stock", {
      detail: { symbol: button.dataset.symbol, date: day },
    }));
  });
  sortTimeButton.addEventListener("click", () => {
    sealTimeAscending = !sealTimeAscending;
    sortTimeButton.parentElement.setAttribute("aria-sort", sealTimeAscending ? "ascending" : "descending");
    sortTimeButton.querySelector("span").textContent = sealTimeAscending ? "↑" : "↓";
    updateStockFilter();
  });
  reset.addEventListener("click", () => {
    const selectedButton = [...rankRows.querySelectorAll("button[data-concept]")]
      .find((button) => button.dataset.concept === activeConcept);
    activeConcept = "";
    if (search) search.value = "";
    updateStockFilter();
    (selectedButton || search)?.focus();
  });
  scope.addEventListener("change", render);
  search?.addEventListener("input", updateStockFilter);
  document.addEventListener("review-date-updated", () => {
    activeConcept = "";
    if (search) search.value = "";
    render();
  });
  render();
})();
