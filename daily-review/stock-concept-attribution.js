(() => {
  "use strict";

  const dateSelect = document.getElementById("review-date");
  const search = document.getElementById("stock-concept-attribution-search");
  const status = document.getElementById("stock-concept-attribution-status");
  const rows = document.getElementById("stock-concept-attribution-rows");
  const source = document.getElementById("stock-concept-attribution-data");
  if (!dateSelect || !search || !status || !rows || !source) return;

  const data = JSON.parse(source.textContent);
  const count = new Intl.NumberFormat("zh-CN");
  const rho = new Intl.NumberFormat("zh-CN", { minimumFractionDigits: 3, maximumFractionDigits: 3 });
  const rankCount = 3;

  function openButton(className, eventName, detail) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = className;
    button.addEventListener("click", () => document.dispatchEvent(new CustomEvent(eventName, { detail })));
    return button;
  }

  function createLabel(tag, value, className) {
    const element = document.createElement(tag);
    element.textContent = value;
    element.className = className;
    return element;
  }

  function showEmpty(message) {
    const cell = rows.insertRow().insertCell();
    cell.colSpan = rankCount + 1;
    cell.className = "stock-concept-attribution-empty";
    cell.textContent = message;
  }

  function matchesQuery(stock, query) {
    const includes = (value) => String(value ?? "").toLowerCase().includes(query);
    return includes(stock.name) || includes(stock.symbol) ||
      stock.results.some((concept) => includes(concept.name) || includes(concept.code));
  }

  function renderStock(stock, day) {
    const row = rows.insertRow();
    const stockCell = document.createElement("th");
    stockCell.scope = "row";
    const stockLink = openButton("review-stock-link", "quote-review:open-stock", { symbol: stock.symbol, date: day });
    if (stock.name) stockLink.append(createLabel("span", stock.name, "security-name"));
    stockLink.append(createLabel("span", stock.symbol, "security-code"));
    stockCell.append(stockLink);
    row.append(stockCell);

    if (!stock.results.length) {
      const cell = row.insertCell();
      cell.colSpan = rankCount;
      cell.className = "stock-concept-attribution-empty";
      cell.textContent = stock.conceptCount ? "无达到样本要求的正相关概念" : "当日暂无财联社概念归属";
      return;
    }

    for (let index = 0; index < rankCount; index += 1) {
      const cell = row.insertCell();
      const result = stock.results[index];
      if (!result) {
        cell.className = "stock-concept-attribution-empty";
        cell.textContent = "—";
        continue;
      }
      const concept = openButton("stock-concept-attribution-concept", "quote-review:open-mainline", { code: result.code, date: day });
      concept.textContent = result.name || result.code;
      const reading = document.createElement("div");
      reading.className = "stock-concept-attribution-reading";
      const pairs = createLabel("span", count.format(result.paired) + "/" + count.format(data.window) + " 日", "stock-concept-attribution-pairs");
      pairs.title = "有效配对交易日";
      reading.append(createLabel("span", "ρ " + rho.format(result.correlation), "stock-concept-attribution-rho"), pairs);
      cell.append(concept, reading);
    }
  }

  function render() {
    const day = dateSelect.value || data.latest;
    const record = data.days?.[day];
    rows.replaceChildren();
    search.disabled = !record?.rows.length;

    if (!record) {
      status.textContent = day ? day + " 暂无相似度数据" : "暂无相似度数据";
      showEmpty("该交易日暂无可用的个股与概念配对数据。");
      return;
    }

    const stocks = record.rows;
    const query = search.value.trim().toLowerCase();
    const displayed = query ? stocks.filter((stock) => matchesQuery(stock, query)) : stocks;
    const ranked = stocks.filter((stock) => stock.results.length).length;
    const range = record.start ? record.start + " 至 " + day + " · " : "";
    status.textContent = range + "收盘涨停 " + count.format(stocks.length) + " 只 · " +
      count.format(ranked) + " 只有排名" + (query ? " · 搜索命中 " + count.format(displayed.length) + " 只" : "");

    if (!displayed.length) {
      showEmpty(query && stocks.length ? "暂无匹配的股票或概念。" : "当日暂无可展示的收盘涨停股。");
      return;
    }
    for (const stock of displayed) renderStock(stock, day);
  }

  search.addEventListener("input", render);
  document.addEventListener("review-date-updated", render);
  render();
})();
