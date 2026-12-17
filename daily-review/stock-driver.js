(() => {
  "use strict";

  const byId = (key) => document.getElementById("stock-driver-" + key);
  const source = byId("data");
  const stockSource = document.getElementById("stock-similarity-data");
  if (!byId("view") || !source || !stockSource) return;

  const { dates, groups, members, weights, ipoWarmup, history: extraReturns = {} } = JSON.parse(source.textContent);
  const stockData = JSON.parse(stockSource.textContent);
  const limitHistory = JSON.parse(document.getElementById("stock-limit-history-data")?.textContent || "null");
  const periods = { 20: [20, 5], 60: [60, 20], 120: [120, 60, 20] };
  const thresholds = { 5: 5, 20: 10, 60: 20, 120: 30 };
  const phases = {
    上涨: { 上涨: "独立主升", 震荡: "高位整理", 下跌: "强势回撤" },
    震荡: { 上涨: "近期启动", 震荡: "独立震荡", 下跌: "近期走弱" },
    下跌: { 上涨: "超跌反弹", 震荡: "低位整理", 下跌: "持续走弱" },
  };
  const reviewDate = document.getElementById("review-date");
  const dateSelect = byId("date");
  const windowSelect = byId("window");
  const levelSelect = byId("level");
  const driverView = byId("view");
  const industryRows = byId("industry-rows");
  const conceptRows = byId("concept-rows");
  const summary = byId("evidence");
  const count = new Intl.NumberFormat("zh-CN");
  const coefficient = new Intl.NumberFormat("zh-CN", { minimumFractionDigits: 3, maximumFractionDigits: 3 });
  const percent = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 2, signDisplay: "exceptZero" });
  const windows = [20, 60, 120];
  const industryUpgrade = .03;
  const rawFloor = .35;
  const leadGap = .08;
  const partialFloor = .25;
  const strongLinkFloor = .60;
  const epsilon = 1e-10;
  const rollingPoints = 60;
  const stockPositions = new Map(stockData.dates.map((day, index) => [day, index]));
  const driverPositions = new Map(dates.map((day, index) => [day, index]));
  const alignedPositions = dates.map((day) => stockPositions.get(day));
  const items = Object.entries(stockData.stocks).map(([code, [name, initials]]) => ({
    code, name: [name || code, initials].filter(Boolean).join(" "), label: (name || code) + " · " + code,
  })).sort((a, b) => a.code.localeCompare(b.code));
  const symbols = new Set(items.map((item) => item.code));
  const market = byId("market");
  const marketVerdict = byId("market-verdict");
  const marketSearch = byId("market-search");
  const marketRows = byId("market-rows");
  const marketStatus = byId("market-status");
  const marketPage = byId("market-page");
  const marketPrevious = byId("market-prev");
  const marketNext = byId("market-next");
  const marketCache = new Map();
  const marketState = { key: "", job: null, result: null, page: 0 };
  const marketPageSize = 15;
  const verdictGroups = {
    "单侧跟随": ["更贴近概念", "更贴近行业", "概念相关较高"],
    "行业与概念联动": ["行业与概念共振", "行业与概念均有联动", "行业与概念强弱接近"],
    "低相关走势": Object.values(phases).flatMap(row => Object.values(row).map(name => "低相关·" + name)),
    "样本与证据不足": ["证据不足", "新股样本不足", "低相关·短期样本不足"],
  };
  let primary = "";
  let secondary = "";
  const viewState = { symbol: "", end: dates.length - 1, window: 60, level: "auto", concept: "" };
  let model = null;
  let activeConcept = "";
  let performancePoints = [];
  let rolling = [];

  const picker = window.RelationsCombobox.attach({
    input: byId("stock"),
    items,
    onSelect(symbol) {
      if (symbol === viewState.symbol) return;
      viewState.symbol = symbol;
      viewState.concept = "";
      render();
    },
  });
  const chart = byId("chart");
  const rollingChart = byId("rolling-chart");
  const performancePointer = window.RelationsChartPointer.attach(chart, byId("chart-readout"), drawCharts);
  const rollingPointer = window.RelationsChartPointer.attach(rollingChart, byId("rolling-readout"), drawCharts);

  const value = (number) => Number.isFinite(number) ? coefficient.format(number) : "—";
  const movement = (number) => Number.isFinite(number) ? percent.format(number) + "%" : "—";
  const required = (window = viewState.window) => Math.ceil(window * .8);
  const bounded = (number) => Math.max(-1, Math.min(1, number));

  function append(parent, tag, content, className) {
    const element = document.createElement(tag);
    element.textContent = content;
    if (className) element.className = className;
    parent.append(element);
    return element;
  }

  function emptyRow(body, span, content) {
    const cell = body.insertRow().insertCell();
    cell.colSpan = span;
    cell.className = "stock-driver-empty";
    cell.textContent = content;
  }

  function active(day, intervals) {
    return intervals.some(([start, end]) => start <= day && (!end || day < end));
  }

  function groupedMemberships(symbol) {
    const grouped = new Map();
    for (const [code, start, end] of members[symbol] || []) {
      if (!groups[code]) continue;
      if (!grouped.has(code)) grouped.set(code, []);
      grouped.get(code).push([start, end]);
    }
    return grouped;
  }

  function groupReturns(group, intervals, stock, stockWeights, ambiguousDays, firstIndex, end) {
    const series = new Array(end + 1);
    for (let index = firstIndex; index <= end; index += 1) {
      if (ambiguousDays?.[index]) continue;
      const totals = group.days[index];
      if (!totals) continue;
      let [weight, weightedReturn, memberCount] = totals;
      if (!Number.isFinite(weight) || !Number.isFinite(weightedReturn) || !Number.isFinite(memberCount)) continue;
      const ownWeight = stockWeights[index];
      const ownReturn = stock[index];
      if (Number.isFinite(ownWeight) && ownWeight > 0 && Number.isFinite(ownReturn) && active(dates[index], intervals)) {
        weight -= ownWeight;
        weightedReturn -= ownWeight * ownReturn;
        memberCount -= 1;
      }
      if (memberCount >= 2 && weight > 0) series[index] = weightedReturn / weight;
    }
    return series;
  }

  function commonSample(series, start, end) {
    const sample = series.map(() => []);
    for (let index = Math.max(0, start); index <= end; index += 1) {
      const values = series.map((item) => item[index]);
      if (!values.every(Number.isFinite)) continue;
      for (const [position, observation] of values.entries()) sample[position].push(observation);
    }
    return sample;
  }

  function pearson(left, right) {
    if (left.length < 2) return null;
    const leftMean = left.reduce((sum, number) => sum + number, 0) / left.length;
    const rightMean = right.reduce((sum, number) => sum + number, 0) / right.length;
    let cross = 0;
    let leftSquares = 0;
    let rightSquares = 0;
    for (const [index, value] of left.entries()) {
      const leftDelta = value - leftMean;
      const rightDelta = right[index] - rightMean;
      cross += leftDelta * rightDelta;
      leftSquares += leftDelta * leftDelta;
      rightSquares += rightDelta * rightDelta;
    }
    if (leftSquares <= epsilon || rightSquares <= epsilon) return null;
    return bounded(cross / Math.sqrt(leftSquares * rightSquares));
  }

  function pair(stock, group, start, end) {
    const [left, right] = commonSample([stock, group], start, end);
    const n = left.length;
    return { n, raw: start >= 0 && n >= required(end - start + 1) ? pearson(left, right) : null };
  }

  function compareSeries(stock, industry, concept, start, end) {
    const [stockSample, industrySample, conceptSample] = commonSample([stock, industry, concept], start, end);
    const n = stockSample.length;
    if (start < 0 || n < required(end - start + 1)) return { n, industry: null, raw: null, partial: null, related: null };

    const industryRho = pearson(stockSample, industrySample);
    const raw = pearson(stockSample, conceptSample);
    const related = pearson(industrySample, conceptSample);
    if (![industryRho, raw, related].every(Number.isFinite)) {
      return { n, industry: industryRho, raw, partial: null, related };
    }
    const residualProduct = (1 - industryRho ** 2) * (1 - related ** 2);
    const partial = residualProduct > epsilon ?
      bounded((raw - industryRho * related) / Math.sqrt(residualProduct)) : null;
    return { n, industry: industryRho, raw, partial, related };
  }

  function chooseIndustry(industry, stock, start, end, industryLevel) {
    const ordered = industry.filter((group) => !group.ambiguous && Number.isFinite(group.raw));
    if (industryLevel !== "auto") {
      const level = Number(industryLevel);
      const conflict = industry.some((group) => group.level === level && group.ambiguous);
      return { industry: ordered.find((group) => group.level === level) || null,
        note: conflict ? "截至日该层级存在多重行业归属，无法确定行业对照。" : "按所选申万层级比较。" };
    }
    if (!ordered.length) return { industry: null, note: "所选区间暂无可用的申万行业对照。" };
    if (ordered.length === 1) {
      return { industry: ordered[0], note: "自动采用有足够有效日的申万行业。" };
    }
    const [stockCommon, ...groupCommon] = commonSample([stock, ...ordered.map((entry) => entry.returns)], start, end);
    const scores = groupCommon.map((sample) =>
      stockCommon.length >= required(end - start + 1) ? pearson(stockCommon, sample) : null);
    if (!scores.every(Number.isFinite)) {
      return { industry: ordered[0], note: "跨层级共同样本不足，采用有足够有效日的最浅层级。" };
    }
    let selected = 0;
    for (let index = 1; index < ordered.length; index += 1) {
      if (scores[index] - scores[selected] + epsilon >= industryUpgrade) selected = index;
    }
    return { industry: ordered[selected], note: "跨层级共同样本 " + count.format(stockCommon.length) +
      " 日。更深层级需提高至少 0.03 才采用。", common: new Map(ordered.map((entry, index) => [entry.code, scores[index]])) };
  }

  function buildModel(scope = viewState, marketOnly = false) {
    const { symbol, end, window, level: industryLevel } = scope;
    if (end < 0 || !symbol) return null;
    const day = dates[end];
    const start = end - window + 1;
    const firstIndex = marketOnly ? Math.max(0, start) : 0;
    const stockSeries = stockData.returns[symbol] || [];
    const ipoRange = ipoWarmup?.bySymbol?.[symbol];
    const stock = new Array(end + 1);
    let ipoExcluded = 0;
    let usableStockDays = 0;
    let restored = 0;
    for (let index = firstIndex; index <= end; index += 1) {
      const date = dates[index];
      if (ipoRange && date >= ipoRange[0] && date <= ipoRange[1]) {
        if (index >= start) ipoExcluded += 1;
        continue;
      }
      const position = alignedPositions[index];
      const stockReturn = stockSeries[position] ?? extraReturns[symbol]?.[position];
      if (index >= start && stockSeries[position] == null && Number.isFinite(stockReturn)) restored += 1;
      stock[index] = stockReturn;
      if (index >= start && Number.isFinite(stockReturn)) usableStockDays += 1;
    }
    const model = { stock, start, end, day, ipoExcluded, usableStockDays, restored };
    if (marketOnly && ipoExcluded && usableStockDays < required(window)) {
      return { ...model, industry: [], chosen: { industry: null }, concept: [] };
    }
    const ownWeights = weights[symbol] || [];
    const groupIntervals = groupedMemberships(symbol);
    const ambiguityByLevel = new Map();
    for (const level of [1, 2, 3]) {
      const levelIntervals = [...groupIntervals].filter(([code]) => Number(groups[code].level) === level)
        .map(([, intervals]) => intervals);
      if (levelIntervals.length > 1) {
        const ambiguousDays = new Array(end + 1);
        for (let index = firstIndex; index <= end; index += 1) {
          ambiguousDays[index] = levelIntervals.filter((intervals) => active(dates[index], intervals)).length > 1;
        }
        ambiguityByLevel.set(level, ambiguousDays);
      }
    }
    const candidates = [];
    for (const [code, intervals] of groupIntervals) {
      if (!active(day, intervals)) continue;
      const group = groups[code];
      const level = Number(group.level);
      const ambiguousDays = ambiguityByLevel.get(level);
      candidates.push({ code, name: group.name, level, ambiguous: Boolean(ambiguousDays?.[end]),
        returns: groupReturns(group, intervals, stock, ownWeights, ambiguousDays, firstIndex, end) });
    }
    const industry = candidates.filter((group) => group.level > 0).map((group) => ({
      ...group, ...(group.ambiguous ? { n: 0, raw: null } : pair(stock, group.returns, start, end)),
    })).sort((a, b) => a.level - b.level || a.code.localeCompare(b.code));
    const chosen = chooseIndustry(industry, stock, start, end, industryLevel);
    const concept = candidates.filter((group) => group.level === 0).map((group) => {
      const result = chosen.industry ?
        compareSeries(stock, chosen.industry.returns, group.returns, start, end) :
        { ...pair(stock, group.returns, start, end), industry: null, partial: null };
      return { ...group, ...result };
    }).sort((a, b) => (b.raw ?? -Infinity) - (a.raw ?? -Infinity) ||
      (b.partial ?? -Infinity) - (a.partial ?? -Infinity) || b.n - a.n || a.code.localeCompare(b.code));
    return { ...model, industry, chosen, concept };
  }

  function pricePerformance(model, days) {
    const start = model.end - days + 1;
    const recent = model.stock.slice(Math.max(0, start), model.end + 1).filter(Number.isFinite);
    const sample = { start, days, n: recent.length };
    if (start < 0 || recent.length < required(days)) return sample;
    let price = 1;
    let high = 1;
    let low = 1;
    let rise = 0;
    let drop = 0;
    for (const change of recent) {
      price *= 1 + change / 100;
      rise = Math.max(rise, (price / low - 1) * 100);
      drop = Math.max(drop, (1 - price / high) * 100);
      high = Math.max(high, price);
      low = Math.min(low, price);
    }
    const total = (price - 1) * 100;
    const direction = Math.abs(total) + epsilon < thresholds[days] ? "震荡" : total > 0 ? "上涨" : "下跌";
    return { ...sample, total, rise, drawdown: -drop, direction };
  }

  function lowCorrelation(model, best) {
    const windows = periods[model.end - model.start + 1];
    const main = pricePerformance(model, windows[0]);
    const short = pricePerformance(model, windows.at(-1));
    const prefix = "行业和领先概念相关系数均低于 0.35。";
    if (!short.direction) {
      return { label: "低相关·短期样本不足", best,
        reason: prefix + `近 ${short.days} 日仅有 ${short.n} 个有效日。` };
    }
    const phase = phases[main.direction][short.direction];
    const reason = [main, short].map(item => `近 ${item.days} 日 ${movement(item.total)}（${item.direction}）`).join("，");
    return { label: "低相关·" + phase, best, reason: prefix + reason + "。" };
  }

  function classify(model) {
    const minimum = required(model.end - model.start + 1);
    if (model.ipoExcluded && model.usableStockDays < minimum) {
      return { label: "新股样本不足",
        reason: "剔除上市初期后，个股有 " + count.format(model.usableStockDays) +
          " 个有效日，当前窗口至少需要 " + count.format(minimum) + " 日。" };
    }
    const industry = model.chosen.industry;
    const comparable = model.concept.filter((concept) => Number.isFinite(concept.raw) && Number.isFinite(concept.industry));
    const independent = comparable.find((concept) => concept.raw >= rawFloor &&
      concept.raw - concept.industry + epsilon >= leadGap && concept.partial >= partialFloor);
    if (independent) {
      return { label: "更贴近概念", best: independent,
        reason: "该概念在相同样本中领先行业，控制行业后仍达到正相关门槛。" };
    }
    const best = comparable[0];
    if (model.usableStockDays < minimum) return { label: "证据不足",
      reason: `个股仅有 ${model.usableStockDays} 个有效收益日，至少需要 ${minimum} 日。` };
    if (!industry) return { label: "证据不足", reason: "所选行业缺少唯一、样本充足且可计算相关性的对照，见行业明细。" };
    if (!best) {
      const most = Math.max(0, ...model.concept.map(group => group.n));
      return { label: "证据不足", reason: model.concept.length ?
        `三方共同有效日最多 ${most} 日，至少需要 ${minimum} 日且各方收益须有波动。` : "截至日缺少有效财联社概念归属。" };
    }
    const gap = best.raw - best.industry;
    if (best.industry >= rawFloor && gap - epsilon <= -leadGap) {
      return { label: "更贴近行业", best, reason: "在与排名最靠前概念的共同样本中，个股与行业的相关系数较高。" };
    }
    if (best.raw < rawFloor && best.industry < rawFloor) {
      return lowCorrelation(model, best);
    }
    if (best.raw >= strongLinkFloor && best.industry >= strongLinkFloor) {
      const label = best.related >= strongLinkFloor ? "行业与概念共振" : "行业与概念均有联动";
      let reason = "控制行业后，概念偏相关暂不可计算。";
      if (Number.isFinite(best.partial)) {
        reason = best.partial >= partialFloor ?
          "控制行业后，概念仍有额外同向联动。" : "控制行业后，概念的额外同向联动较弱。";
      }
      return { label, best, reason };
    }
    if (best.raw >= rawFloor && gap + epsilon >= leadGap) {
      return { label: "概念相关较高", best, reason: "概念原始相关性领先，控制行业后的联动仍待确认。" };
    }
    return { label: "行业与概念强弱接近", best, reason: "行业与领先概念的相关系数差距不足 0.08。" };
  }

  function renderVerdict(decision) {
    summary.replaceChildren();
    byId("verdict").textContent = decision?.label || "暂无数据";
    if (!decision) return;
    append(summary, "li", decision.reason);
    if (model.restored) append(summary, "li", `个股有效 ${model.usableStockDays} 日，其中 ${model.restored} 日采用当时未入选股票池的实际成交行情。`);
    append(summary, "li", model.chosen.note);
    if (model.ipoExcluded) {
      append(summary, "li", "自上市日起的首 " + ipoWarmup.sessions + " 个交易日为观察期，本窗口剔除 " +
        count.format(model.ipoExcluded) + " 日。");
    }
    if (decision.best) {
      const best = decision.best;
      append(summary, "li", best.name + " · 共同有效日 " + count.format(best.n) + " / " + viewState.window);
      append(summary, "li", "个股与行业 ρ " + value(best.industry) + " · 个股与概念 ρ " + value(best.raw) +
        " · 行业与概念 ρ " + value(best.related) + " · 控制行业后 ρ " + value(best.partial));
    }
  }

  function updateMarketSelection() {
    for (const button of marketRows?.querySelectorAll("button[data-symbol]") || []) {
      const selected = button.dataset.symbol === viewState.symbol;
      button.setAttribute("aria-pressed", String(selected));
      button.closest("tr").classList.toggle("is-selected", selected);
    }
  }

  function renderMarketRows() {
    const query = marketSearch.value.trim().toLocaleLowerCase("zh-CN");
    const allowed = secondary ? [secondary] : verdictGroups[primary];
    const filtered = (marketState.result?.rows || []).filter((record) =>
      (!allowed || allowed.includes(record.verdict)) && (!query || record.searchText.includes(query)));
    const pageCount = Math.ceil(filtered.length / marketPageSize);
    marketState.page = Math.min(marketState.page, Math.max(0, pageCount - 1));
    const first = marketState.page * marketPageSize;
    marketPage.textContent = pageCount ? count.format(filtered.length) + " 只 · 第 " +
      (marketState.page + 1) + " / " + pageCount + " 页" : "";
    marketPrevious.disabled = marketState.page === 0;
    marketNext.disabled = marketState.page + 1 >= pageCount;
    marketRows.replaceChildren();
    if (!filtered.length) {
      let message = "暂无市场样本。";
      if (marketState.job) message = "正在计算全市场跟随结论。";
      else if (marketState.result?.rows.length) message = "暂无符合筛选条件的股票。";
      emptyRow(marketRows, 8, message);
      return;
    }
    for (const record of filtered.slice(first, first + marketPageSize)) {
      const row = marketRows.insertRow();
      const heading = append(row, "th", "");
      heading.scope = "row";
      const button = append(heading, "button", record.name, "review-stock-link");
      button.type = "button";
      button.dataset.symbol = record.symbol;
      append(button, "small", record.symbol, "security-code");
      row.insertCell().textContent = record.verdict;
      row.insertCell().textContent = record.industry || "—";
      row.insertCell().textContent = record.concept || "—";
      row.insertCell().textContent = value(record.industryRho);
      row.insertCell().textContent = value(record.conceptRho);
      row.insertCell().textContent = value(record.partial);
      row.insertCell().textContent = Number.isFinite(record.pairs) ? count.format(record.pairs) + " / " + viewState.window : "—";
    }
    updateMarketSelection();
  }

  function renderClassification() {
    const result = marketState.result;
    const total = result?.rows.length || 0;
    const quantity = label => result?.counts[label] || 0;
    const groupCount = group => verdictGroups[group].reduce((sum, label) => sum + quantity(label), 0);
    const first = byId("primary");
    const second = byId("secondary");
    first.replaceChildren();
    second.replaceChildren();
    second.parentElement.hidden = !primary;
    function addChoice(parent, key, size, selected) {
      const text = parent === second && primary === "低相关走势" ? key.replace(/^低相关·/, "") : key;
      const button = append(parent, "button", text || "全部");
      button.type = "button";
      button.dataset.choice = key;
      button.disabled = !total;
      button.setAttribute("aria-pressed", String(selected === key));
      button.setAttribute("aria-controls", "stock-driver-market-rows");
      append(button, "span", result ? count.format(size) : "—");
    }
    addChoice(first, "", total, primary);
    for (const group of Object.keys(verdictGroups)) addChoice(first, group, groupCount(group), primary);
    if (!primary) return;
    addChoice(second, "", groupCount(primary), secondary);
    for (const label of verdictGroups[primary]) addChoice(second, label, quantity(label), secondary);
  }

  function showMarketResult(result) {
    marketState.result = result;
    market.removeAttribute("aria-busy");
    const available = Boolean(result?.rows.length);
    renderClassification();
    marketSearch.disabled = !available;
    if (result) {
      const day = dates[viewState.end];
      marketStatus.textContent = available ?
        day + " · " + count.format(result.rows.length) + " 只沪深主板个股" : "所选日暂无可用市场样本。";
    }
    renderMarketRows();
  }

  function marketRecord(scope, item) {
    const comparison = buildModel({ ...scope, symbol: item.code }, true);
    const verdict = classify(comparison);
    const industry = comparison.chosen.industry;
    const concept = verdict.best;
    return {
      symbol: item.code,
      name: stockData.stocks[item.code][0] || item.code,
      searchText: item.label.toLocaleLowerCase("zh-CN"),
      verdict: verdict.label,
      industry: industry?.name,
      concept: concept?.name,
      industryRho: concept?.industry ?? industry?.raw,
      conceptRho: concept?.raw,
      partial: concept?.partial,
      pairs: concept?.n,
    };
  }

  function cancelMarketJob() {
    if (!marketState.job) return;
    window.clearTimeout(marketState.job.timer);
    marketState.job = null;
    market.removeAttribute("aria-busy");
  }

  function requestMarket() {
    if (!market) return;
    if (driverView.hidden) {
      cancelMarketJob();
      return;
    }
    const { end, window, level } = viewState;
    const key = [end, window, level].join("|");
    if (key === marketState.key && (marketState.job || marketState.result)) {
      updateMarketSelection();
      return;
    }
    cancelMarketJob();
    marketState.key = key;
    marketState.page = 0;
    if (marketCache.has(key)) {
      const cached = marketCache.get(key);
      marketCache.delete(key);
      marketCache.set(key, cached);
      showMarketResult(cached);
      return;
    }
    const stockIndex = alignedPositions[end];
    const universe = stockIndex === undefined ? [] :
      items.filter((item) => Number.isFinite(stockData.returns[item.code]?.[stockIndex]));
    if (!universe.length) {
      showMarketResult({ rows: [], counts: {} });
      return;
    }
    const scope = { end, window, level };
    const job = { timer: null, index: 0, reportedAt: 0, rows: [], counts: {} };
    marketState.job = job;
    showMarketResult(null);
    market.setAttribute("aria-busy", "true");
    marketStatus.textContent = "正在计算 " + count.format(universe.length) + " 只沪深主板个股。";

    function runBatch() {
      if (marketState.job !== job) return;
      if (driverView.hidden) {
        cancelMarketJob();
        return;
      }
      const deadline = performance.now() + 12;
      do {
        const record = marketRecord(scope, universe[job.index]);
        job.rows.push(record);
        job.counts[record.verdict] = (job.counts[record.verdict] || 0) + 1;
        job.index += 1;
      } while (job.index < universe.length && performance.now() < deadline);

      if (job.index < universe.length) {
        if (performance.now() - job.reportedAt >= 250) {
          job.reportedAt = performance.now();
          marketStatus.textContent = "已计算 " + count.format(job.index) + " / " + count.format(universe.length) + " 只。";
        }
        job.timer = setTimeout(runBatch, 0);
        return;
      }
      const result = { rows: job.rows, counts: job.counts };
      marketCache.set(key, result);
      if (marketCache.size > 6) marketCache.delete(marketCache.keys().next().value);
      marketState.job = null;
      showMarketResult(result);
    }

    job.timer = setTimeout(runBatch, 0);
  }

  function renderTables() {
    industryRows.replaceChildren();
    conceptRows.replaceChildren();
    const industryLevels = [1, 2, 3].flatMap((level) => {
      const matches = model?.industry.filter((group) => group.level === level) || [];
      return matches.length ? matches : [{ level, name: "—" }];
    });
    for (const group of industryLevels) {
      const row = industryRows.insertRow();
      const selected = Boolean(group.code && model?.chosen.industry?.code === group.code);
      row.classList.toggle("is-selected", selected);
      row.insertCell().textContent = "申万 " + ["", "一级", "二级", "三级"][group.level];
      const name = row.insertCell();
      name.textContent = group.name;
      const shared = model?.chosen.common?.get(group.code);
      row.insertCell().textContent = value(group.raw);
      row.insertCell().textContent = group.ambiguous || !group.code ? "—" : count.format(group.n) + " / " + viewState.window;
      const status = !group.code ? "暂无覆盖" : selected ? "已采用" : Number.isFinite(group.raw) ? "—" : "有效样本不足或无波动";
      row.insertCell().textContent = group.ambiguous ? "截至日归属冲突" : status +
        (Number.isFinite(shared) ? " · 共同样本 ρ " + value(shared) : "");
    }
    if (!model?.concept.length) emptyRow(conceptRows, 6, "截至日暂无可用的财联社概念归属。");
    for (const [index, group] of (model?.concept || []).entries()) {
      const row = conceptRows.insertRow();
      row.insertCell().textContent = Number.isFinite(group.raw) ? count.format(index + 1) : "—";
      const selector = append(row.insertCell(), "button", group.name, "stock-driver-concept-button");
      selector.type = "button";
      selector.dataset.concept = group.code;
      row.insertCell().textContent = value(group.raw);
      row.insertCell().textContent = value(group.industry);
      row.insertCell().textContent = value(group.partial);
      row.insertCell().textContent = count.format(group.n) + " / " + viewState.window;
    }
  }

  function chartTracks() {
    return [
      { key: "stock", label: stockData.stocks[viewState.symbol]?.[0] || "个股", color: "--stock-driver-stock-color", fallback: "#61d3df" },
      { key: "industry", label: model?.chosen.industry?.name || "行业", color: "--stock-driver-industry-color", fallback: "#91d6a6" },
      { key: "concept", label: model?.concept.find((entry) => entry.code === activeConcept)?.name || "概念", color: "--stock-driver-concept-color", fallback: "#ecbc78", dash: [5, 3] },
    ];
  }

  function periodMetrics(days, industry, concept) {
    const sample = pricePerformance(model, days);
    if (!sample.direction) return sample;
    const { start } = sample;
    const { end, stock } = model;
    if (industry && concept) {
      const comparison = compareSeries(stock, industry.returns, concept.returns, start, end);
      sample.industry = comparison.industry;
      sample.concept = comparison.raw;
      sample.partial = comparison.partial;
    } else if (industry || concept) {
      const group = industry || concept;
      sample[industry ? "industry" : "concept"] = pair(stock, group.returns, start, end).raw;
    }
    if (limitHistory?.dates?.[0] <= dates[start] && limitHistory.dates.at(-1) >= dates[end]) {
      const events = limitHistory.stocks[viewState.symbol] || [];
      sample.limits = events.filter(([day, side, sealed]) => {
        const index = driverPositions.get(day);
        return side === "up" && sealed && index >= start && index <= end && Number.isFinite(stock[index]);
      }).length;
    }
    return sample;
  }

  function renderPeriods(industry, concept) {
    const panel = byId("periods");
    panel.hidden = !model;
    if (!model) return;
    const columns = periods[viewState.window].map(days => periodMetrics(days, industry, concept));
    byId("period-context").textContent = [stockData.stocks[viewState.symbol]?.[0], industry?.name, concept?.name]
      .filter(Boolean).join(" · ");
    const header = byId("period-header");
    header.replaceChildren();
    append(header, "th", "指标");
    for (const col of columns) {
      append(header, "th", `近 ${col.days} 日 · ${col.direction || "样本不足"}`);
    }
    const body = byId("period-body");
    body.replaceChildren();
    const metrics = [
      ["累计收益率", "total", movement], ["最大上涨幅度", "rise", movement],
      ["最大回撤幅度", "drawdown", movement], ["行业相关系数", "industry", value],
      ["概念相关系数", "concept", value], ["概念偏相关系数", "partial", value],
      ["收盘涨停次数", "limits", number => Number.isFinite(number) ? number + " 次" : "—"],
    ];
    for (const [title, key, format] of metrics) {
      const row = body.insertRow();
      append(row, "th", title).scope = "row";
      for (const col of columns) {
        const cell = append(row, "td", format(col[key]));
        if (format === movement && col[key]) cell.style.color = col[key] > 0 ? "var(--up)" : "var(--down)";
      }
    }
    byId("period-note").textContent = "个股有效日 " + columns.map(col => `${col.n}/${col.days}`).join(" · ") +
      "。按证券代码衔接历史成交，以当日实际涨停价统计收盘封板。";
  }

  function updateComparison() {
    for (const button of conceptRows.querySelectorAll("button[data-concept]")) {
      const selected = button.dataset.concept === activeConcept;
      button.setAttribute("aria-pressed", String(selected));
      button.closest("tr").classList.toggle("is-selected", selected);
    }
    const industry = model?.chosen.industry;
    const concept = model?.concept.find((entry) => entry.code === activeConcept);
    renderPeriods(industry, concept);
    const useIndustry = Boolean(industry);
    const useConcept = Boolean(concept);
    byId("chart-status").textContent = useIndustry && useConcept ? "采用两组对照的共同有效日" :
      useIndustry ? "采用个股与行业的共同有效日" :
      useConcept ? "采用个股与概念的共同有效日" : "";

    performancePoints = [];
    rolling = [];
    if (model && (useIndustry || useConcept)) {
      const { stock, start, end } = model;
      const indexValue = { stock: 1, industry: 1, concept: 1 };
      for (let index = Math.max(0, start); index <= end; index += 1) {
        const rates = { stock: stock[index] };
        if (useIndustry) rates.industry = industry.returns[index];
        if (useConcept) rates.concept = concept.returns[index];
        const point = { date: dates[index] };
        if (Object.values(rates).every(Number.isFinite)) {
          for (const [key, rate] of Object.entries(rates)) {
            indexValue[key] *= 1 + rate / 100;
            point[key] = (indexValue[key] - 1) * 100;
          }
        }
        performancePoints.push(point);
      }
      for (let index = Math.max(0, end - rollingPoints + 1); index <= end; index += 1) {
        const windowStart = index - viewState.window + 1;
        const point = { date: dates[index] };
        if (useIndustry && useConcept) {
          const result = compareSeries(stock, industry.returns, concept.returns, windowStart, index);
          Object.assign(point, { industry: result.industry, concept: result.raw, partial: result.partial, n: result.n });
        } else {
          const key = useIndustry ? "industry" : "concept";
          const group = industry || concept;
          const result = pair(stock, group.returns, windowStart, index);
          Object.assign(point, { [key]: result.raw, n: result.n });
        }
        rolling.push(point);
      }
    }
    for (const track of chartTracks()) {
      const label = byId(track.key + "-legend");
      if (!label) continue;
      label.textContent = track.label;
      label.closest("[data-series]").hidden = !performancePoints.some((point) => Number.isFinite(point[track.key]));
    }
    performancePointer.reset();
    rollingPointer.reset();
    drawCharts();
  }

  function drawChart(canvas, empty, pointer, series, tracks, isCorrelation) {
    const values = series.flatMap((point) => tracks.map((track) => point[track.key])).filter(Number.isFinite);
    canvas.hidden = !values.length;
    empty.hidden = values.length > 0;
    if (!values.length) {
      pointer.update(null);
      pointer.paint();
      return;
    }
    const { width, height } = canvas.getBoundingClientRect();
    if (width < 90 || height < 50) return;
    const ratio = window.devicePixelRatio || 1;
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    const context = canvas.getContext("2d");
    if (!context) return;
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    const style = getComputedStyle(canvas);
    const color = (name, fallback) => style.getPropertyValue(name).trim() || fallback;
    context.font = "11px " + style.fontFamily;
    let min = -1, max = 1;
    if (!isCorrelation) {
      min = Math.min(0, ...values);
      max = Math.max(0, ...values);
      if (max - min < .01) max = min + 1;
    }
    const format = isCorrelation ? value : movement;
    const ticks = Array.from({ length: 5 }, (_, index) => min + (max - min) * index / 4);
    const left = 12 + Math.max(...ticks.map((tick) => context.measureText(format(tick)).width));
    const right = width - 12;
    const top = 12;
    const bottom = height - 25;
    const x = (index) => series.length === 1 ? (left + right) / 2 : left + index * (right - left) / (series.length - 1);
    const y = (number) => bottom - (number - min) * (bottom - top) / (max - min);
    context.fillStyle = color("--muted", "#a9b5bd");
    context.textBaseline = "middle";
    context.textAlign = "right";
    for (const tick of ticks) {
      context.strokeStyle = color("--line", "#435058");
      context.beginPath();
      context.moveTo(left, y(tick));
      context.lineTo(right, y(tick));
      context.stroke();
      context.fillText(format(tick), left - 6, y(tick));
    }
    const labelCount = width >= 460 ? 5 : 3;
    const labels = new Set(Array.from({ length: labelCount }, (_, index) =>
      Math.round(index * (series.length - 1) / (labelCount - 1))));
    context.textBaseline = "top";
    for (const index of labels) {
      context.textAlign = index === 0 ? "left" : index === series.length - 1 ? "right" : "center";
      context.fillText(series[index].date.slice(5), x(index), bottom + 8);
    }
    for (const track of tracks) {
      context.strokeStyle = color(track.color, track.fallback);
      context.fillStyle = context.strokeStyle;
      context.lineWidth = 1.7;
      context.setLineDash(track.dash || []);
      context.beginPath();
      let previous = false;
      for (const [index, point] of series.entries()) {
        const number = point[track.key];
        if (!Number.isFinite(number)) {
          previous = false;
          continue;
        }
        if (previous) {
          context.lineTo(x(index), y(number));
        } else {
          context.moveTo(x(index), y(number));
          if (!Number.isFinite(series[index + 1]?.[track.key])) context.fillRect(x(index) - 1, y(number) - 1, 2, 2);
        }
        previous = true;
      }
      context.stroke();
      context.setLineDash([]);
    }
    pointer.update({
      context, points: series, tracks, left, right, top, bottom, x, y,
      describe: (point) => [point.date,
        ...tracks.map((track) => track.label + " " + format(point[track.key])),
        ...(isCorrelation ? ["有效日 " + (point.n ?? 0) + " / " + viewState.window] : [])].join(" · "),
    });
    pointer.paint();
  }

  function drawCharts() {
    const tracks = chartTracks().filter((track) => performancePoints.some((point) => Number.isFinite(point[track.key])));
    drawChart(chart, byId("chart-empty"), performancePointer, performancePoints, tracks, false);
    const rollingTracks = [
      ...chartTracks().filter((track) => track.key !== "stock").map((track) =>
        ({ ...track, label: track.key === "industry" ? "行业 ρ" : "概念 ρ" })),
      { key: "partial", label: "控制行业后 ρ", color: "--accent", fallback: "#61d3df", dash: [3, 3] },
    ].filter((track) => rolling.some((point) => Number.isFinite(point[track.key])));
    drawChart(rollingChart, byId("rolling-empty"), rollingPointer, rolling, rollingTracks, true);
  }

  function pickDate(day) {
    if (!day) return;
    const index = driverPositions.get(day) ?? dates.findLastIndex((date) => date <= day);
    viewState.end = index;
    if (viewState.window > index + 1) {
      viewState.window = windows.findLast((window) => window <= index + 1) ?? windows[0];
    }
  }

  function render() {
    dateSelect.value = dates[viewState.end] || "";
    windowSelect.value = String(viewState.window);
    for (const option of windowSelect.options) option.disabled = Number(option.value) > viewState.end + 1;
    picker.setSelected(viewState.symbol);
    model = buildModel();
    const decision = model ? classify(model) : null;
    const activeDay = model?.day;
    byId("status").textContent = activeDay ?
      activeDay + " · " + viewState.window + " 个交易日窗口 · 至少 " + required() + " 个有效日" :
      "暂无可用的个股、行业和概念行情。";
    activeConcept = model?.concept.some((entry) => entry.code === viewState.concept) ? viewState.concept :
      decision?.best?.code || model?.concept.find((entry) => Number.isFinite(entry.raw))?.code || "";
    renderVerdict(decision);
    renderTables();
    updateComparison();
    requestMarket();
  }

  conceptRows.addEventListener("click", (event) => {
    const button = event.target.closest("button[data-concept]");
    if (!button) return;
    viewState.concept = button.dataset.concept;
    activeConcept = viewState.concept;
    updateComparison();
  });
  dateSelect.addEventListener("change", () => {
    pickDate(dateSelect.value);
    render();
  });
  windowSelect.addEventListener("change", () => {
    viewState.window = Number(windowSelect.value);
    render();
  });
  levelSelect.addEventListener("change", () => {
    viewState.level = levelSelect.value;
    render();
  });
  if (market) {
    function resetMarketPage() {
      marketState.page = 0;
      renderMarketRows();
    }
    marketVerdict.addEventListener("click", event => {
      const button = event.target.closest("button[data-choice]");
      if (!button) return;
      const parent = button.parentElement;
      const key = button.dataset.choice;
      if (parent === byId("primary")) {
        primary = key;
        secondary = "";
      } else {
        secondary = key;
      }
      renderClassification();
      parent.querySelector(`[data-choice="${key}"]`).focus({ preventScroll: true });
      resetMarketPage();
    });
    marketSearch.addEventListener("input", resetMarketPage);
    marketPrevious.addEventListener("click", () => {
      marketState.page = Math.max(0, marketState.page - 1);
      renderMarketRows();
    });
    marketNext.addEventListener("click", () => {
      marketState.page += 1;
      renderMarketRows();
    });
    marketRows.addEventListener("click", (event) => {
      const button = event.target.closest("button[data-symbol]");
      if (!button) return;
      viewState.symbol = button.dataset.symbol;
      viewState.concept = "";
      render();
      const verdict = byId("verdict");
      verdict.tabIndex = -1;
      verdict.focus({ preventScroll: true });
      verdict.scrollIntoView({ block: "center" });
    });
    new MutationObserver(requestMarket).observe(driverView, { attributeFilter: ["hidden"] });
  }
  document.addEventListener("review-date-updated", () => {
    pickDate(reviewDate?.value);
    render();
  });
  document.addEventListener("quote-review:open-driver", (event) => {
    const { symbol, date } = event.detail || {};
    if (symbols.has(symbol)) {
      viewState.symbol = symbol;
      viewState.concept = "";
    }
    pickDate(date);
    render();
  });
  const resize = new ResizeObserver(drawCharts);
  resize.observe(chart);
  resize.observe(rollingChart);
  for (const day of dates.slice().reverse()) dateSelect.add(new Option(day, day));
  picker.setDisabled(!items.length);
  dateSelect.disabled = !dates.length;
  windowSelect.disabled = !dates.length;
  levelSelect.disabled = !dates.length;
  viewState.symbol = symbols.has("000001.SZ") ? "000001.SZ" : items[0]?.code || "";
  if (viewState.window > dates.length) {
    viewState.window = windows.findLast((window) => window <= dates.length) ?? windows[0];
  }
  pickDate(reviewDate?.value);
  window.reviewLinkage = {dates, groups, stockData, buildModel, classify, pair, pearson, alignedPositions, ipoWarmup};
  render();
})();
