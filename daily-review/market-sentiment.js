(() => {
  "use strict";

  const byId = (id) => document.getElementById(id);
  const regimeElement = byId("sentiment-regime");
  if (!regimeElement) return;

  const dateSelect = byId("review-date");
  const read = (id) => JSON.parse(byId(id).textContent);
  const review = read("embedded-data");
  const breadth = read("market-breadth-data");
  const industries = read("industry-daily-returns");
  const turnover = read("market-turnover-data");
  const themeSummary = window.DailyMainlines.summaryFor;
  const regimes = {
    freezing: "冰点行情", broad: "普涨行情", "broad-risk": "普涨 · 封板偏弱", mainline: "主线行情", rotation: "轮动行情",
    weak: "偏弱分化", unclear: "分化待确认", missing: "数据待齐"
  };
  const limits = {
    volumeLookback: 20, expansion: 1.15, contraction: 0.85, broadVolume: 0.90,
    broadBreadth: 0.65, broadIndustries: 2 / 3, iceBreadth: 0.2, iceIndustries: 0.25,
    minimumThemeSeals: 3, themeCoverage: 0.05, maximumThemeSize: 0.20, similarThemes: 0.5,
    mainlineSeals: 6, mainlineShare: 0.25, contractedMainlineShare: 0.30, leadMargin: 0.05,
    rotationBreadth: 0.30, weakBreadth: 0.40,
    sealMinTouches: 20, sealFloor: 0.55, sealCompareDays: 5, sealDrop: 0.10
  };
  const percent = new Intl.NumberFormat("zh-CN", {style: "percent", maximumFractionDigits: 1});
  const decimal = new Intl.NumberFormat("zh-CN", {minimumFractionDigits: 2, maximumFractionDigits: 2});
  const integer = new Intl.NumberFormat("zh-CN");
  const history = new Map();
  const industryDays = new Map(industries.dates.map((day, position) => [day, position]));
  const turnoverDays = Object.keys(turnover.days).sort();
  const eventsByDate = new Map();
  const timeline = byId("sentiment-timeline");
  const previousButton = byId("sentiment-timeline-prev");
  const nextButton = byId("sentiment-timeline-next");
  const timelineButtons = new Map();
  for (const event of review.events) {
    if (!eventsByDate.has(event.date)) eventsByDate.set(event.date, []);
    eventsByDate.get(event.date).push(event);
  }
  const marketDateIndex = new Map(breadth.dates.map((day, position) => [day, position]));

  function participation(day) {
    const position = industryDays.get(day);
    const returns = Object.values(industries.concepts).map((industry) => industry.returns[position]).filter(Number.isFinite);
    const rising = returns.filter((value) => value > 0).length;
    return {rising, total: returns.length, share: returns.length ? rising / returns.length : null};
  }

  function volumeOn(day) {
    const position = turnoverDays.indexOf(day);
    const today = turnover.days[day] || {};
    const series = position >= limits.volumeLookback ?
      turnoverDays.slice(position - limits.volumeLookback, position).map((key) => turnover.days[key].volume) : [];
    const hasFullWindow = series.length === limits.volumeLookback && series.every((value) => Number.isFinite(value) && value > 0);
    const average = hasFullWindow ? series.reduce((sum, value) => sum + value, 0) / series.length : null;
    const ratio = average && today.volume > 0 ? today.volume / average : null;
    const tag = ratio === null ? "量能待齐" :
      ratio >= limits.expansion ? "放量" : ratio <= limits.contraction ? "缩量" : "平量";
    return {shares: today.volume, amount: today.amount, average, ratio, tag};
  }

  function similar(first, second) {
    if (first.code === second.code) return true;
    const other = new Set(second.positive);
    const overlap = first.positive.filter((symbol) => other.has(symbol)).length;
    return overlap / Math.min(first.positive.length, second.positive.length) >= limits.similarThemes;
  }

  function activeThemes(day, marketCount) {
    const ranked = themeSummary(day).filter((theme) =>
      theme.positive.length >= limits.minimumThemeSeals && theme.coverage >= limits.themeCoverage &&
      theme.memberCount <= marketCount * limits.maximumThemeSize && theme.dailyReturn > 0
    ).sort((first, second) => second.positive.length - first.positive.length ||
      second.coverage - first.coverage || first.code.localeCompare(second.code));
    const distinct = [];
    for (const theme of ranked) {
      if (!distinct.some((other) => similar(theme, other))) distinct.push(theme);
    }
    return distinct;
  }

  function snapshot(day) {
    const stocks = breadth.days[day];
    const count = stocks ? stocks.up + stocks.down + stocks.flat : 0;
    const {rising, total, share} = participation(day);
    const volume = volumeOn(day);
    const events = eventsByDate.get(day) || [];
    const upTouches = events.filter((item) => item.direction === "up");
    const sealed = upTouches.filter((item) => item.sealed);
    const down = events.filter((item) => item.direction === "down" && item.sealed).length;
    const up = sealed.length;
    const height = sealed.reduce((max, item) => Math.max(max, item.height || 0), 0);
    const previousDay = breadth.dates[marketDateIndex.get(day) - 1];
    const follow = (eventsByDate.get(previousDay) || []).filter((item) => item.direction === "up" &&
      item.sealed && item.nextDate === day && Number.isFinite(item.nextClose));
    const winners = follow.filter((item) => item.nextClose > 0).length;
    const themes = count && up ? activeThemes(day, count) : [];
    const leading = themes[0];
    const previousLeading = history.get(previousDay)?.leading;
    const focus = leading ? leading.positive.length / up : null;
    const margin = leading ? (leading.positive.length - (themes[1]?.positive.length || 0)) / up : null;
    return {
      count, stocks, stockShare: count ? stocks.up / count : null, rising, total, industryShare: share,
      volume, up, down, height, sealRate: upTouches.length ? up / upTouches.length : null,
      touches: upTouches.length, winners, followed: follow.length, themes, leading, previousLeading, focus, margin,
      eventCoverage: eventsByDate.has(day) && (!Number.isFinite(stocks?.limitUp) || stocks.limitUp === up) &&
        (!Number.isFinite(stocks?.limitDown) || stocks.limitDown === down)
    };
  }

  function sealRisk(day, row) {
    if (row.touches < limits.sealMinTouches || !Number.isFinite(row.sealRate)) return null;
    const position = marketDateIndex.get(day);
    const start = position - limits.sealCompareDays;
    const previous = start < 0 ? [] : breadth.dates.slice(start, position)
      .map((key) => history.get(key)?.sealRate).filter(Number.isFinite);
    const median = previous.length === limits.sealCompareDays
      ? previous.sort((a, b) => a - b)[Math.floor(limits.sealCompareDays / 2)]
      : null;
    const belowFloor = row.sealRate < limits.sealFloor;
    const drop = median === null ? null : median - row.sealRate;
    const falling = drop !== null && drop >= limits.sealDrop;
    return belowFloor || falling ? {median, drop} : null;
  }

  function classify(row) {
    const {stockShare, industryShare, total, volume, up, down, leading, focus, margin, themes, previousLeading} = row;
    if (stockShare === null || total < 31 || !row.eventCoverage || volume.ratio === null) return "missing";
    if (stockShare <= limits.iceBreadth && industryShare <= limits.iceIndustries &&
        ((down > 0 && down >= up) || volume.ratio <= limits.contraction)) return "freezing";
    if (stockShare >= limits.broadBreadth && industryShare >= limits.broadIndustries &&
        up > down && volume.ratio >= limits.broadVolume) return row.sealRisk ? "broad-risk" : "broad";
    const focusThreshold = volume.ratio <= limits.contraction ? limits.contractedMainlineShare : limits.mainlineShare;
    if (up > down && leading && leading.positive.length >= limits.mainlineSeals &&
        focus >= focusThreshold && margin >= limits.leadMargin) return "mainline";
    if (up > down && stockShare >= limits.rotationBreadth && themes.length >= 2 &&
        previousLeading && !similar(leading, previousLeading)) return "rotation";
    if (stockShare < limits.weakBreadth || down >= up) return "weak";
    return "unclear";
  }

  function append(parent, tag, content) {
    const element = document.createElement(tag);
    element.textContent = content;
    parent.append(element);
    return element;
  }

  function setMetric(id, value, detail) {
    const element = byId(id);
    element.textContent = value;
    if (detail) append(element, "small", detail);
  }

  function metricShare(value) {
    return Number.isFinite(value) ? percent.format(value) : "—";
  }

  function updateScrollButtons() {
    const remaining = timeline.scrollWidth - timeline.clientWidth - timeline.scrollLeft;
    previousButton.disabled = timeline.scrollLeft <= 1;
    nextButton.disabled = remaining <= 1;
  }

  function scrollTimeline(direction) {
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    timeline.scrollBy({left: direction * timeline.clientWidth * 0.8, behavior: reducedMotion ? "auto" : "smooth"});
  }

  function renderTrend(day) {
    for (const [key, button] of timelineButtons) {
      if (key === day) button.setAttribute("aria-current", "date");
      else button.removeAttribute("aria-current");
    }
    const selected = timelineButtons.get(day);
    if (selected && timeline.clientWidth) {
      const railBounds = timeline.getBoundingClientRect();
      const itemBounds = selected.getBoundingClientRect();
      const leftGap = itemBounds.left - railBounds.left;
      const rightGap = itemBounds.right - railBounds.right;
      if (leftGap < 0) timeline.scrollLeft += leftGap;
      else if (rightGap > 0) timeline.scrollLeft += rightGap;
    }
    updateScrollButtons();
  }

  function mountTimeline() {
    for (const key of review.dates) {
      const row = history.get(key);
      const button = append(timeline, "button", "");
      button.type = "button";
      button.dataset.regime = row.regime;
      if (row.sealRisk) {
        button.dataset.sealRisk = "true";
        button.title = "涨停封板率 " + metricShare(row.sealRate) + " · 封板偏弱";
      }
      append(button, "time", key.slice(5)).dateTime = key;
      append(button, "span", regimes[row.regime]);
      button.addEventListener("click", () => {
        dateSelect.value = key;
        dateSelect.dispatchEvent(new Event("change", {bubbles: true}));
      });
      timelineButtons.set(key, button);
    }
    previousButton.addEventListener("click", () => scrollTimeline(-1));
    nextButton.addEventListener("click", () => scrollTimeline(1));
    timeline.addEventListener("scroll", updateScrollButtons, {passive: true});
    new ResizeObserver(() => renderTrend(dateSelect.value)).observe(timeline);
  }
  function runLength(day, regime) {
    let length = 0;
    for (let index = review.dates.indexOf(day); index >= 0 && history.get(review.dates[index]).regime === regime; index -= 1) {
      length += 1;
    }
    return length;
  }

  function render() {
    const day = dateSelect.value;
    const row = history.get(day);
    const reasonList = byId("sentiment-reasons");
    const themeLink = byId("sentiment-theme-link");
    reasonList.replaceChildren();
    themeLink.hidden = true;
    const regime = row?.regime || "missing";
    regimeElement.textContent = regimes[regime];
    regimeElement.dataset.regime = regime;
    const streak = regime === "missing" ? 0 : runLength(day, regime);
    byId("sentiment-context").textContent = day ? day + " 收盘" + (streak ? " · 连续 " + streak + " 日" : "") : "";
    const stockDetail = row?.count ? "上涨 " + integer.format(row.stocks.up) + "／" + integer.format(row.count) + " 只" : "";
    setMetric("sentiment-breadth", metricShare(row?.stockShare), stockDetail);
    setMetric("sentiment-limits", row?.eventCoverage ? row.up + "／" + row.down : "—", "收盘封板家数");
    const sealDetail = row?.touches ? row.up + "／" + row.touches + " 只触板" + (row.sealRisk ? " · 封板偏弱" : "") : "";
    setMetric("sentiment-seal", metricShare(row?.sealRate), sealDetail);
    byId("sentiment-seal").toggleAttribute("data-seal-risk", Boolean(row?.sealRisk));
    setMetric("sentiment-height", row?.height ? row.height + " 板" : "—");
    setMetric("sentiment-follow", row?.followed ? metricShare(row.winners / row.followed) : "—",
      row?.followed ? row.winners + "／" + row.followed + " 只有效" : "");
    setMetric("sentiment-focus", metricShare(row?.focus), row?.leading?.name);
    const volume = row?.volume;
    setMetric("sentiment-volume", volume?.ratio === null || !volume ? "—" : decimal.format(volume.ratio) + " 倍",
      volume?.shares ? decimal.format(volume.shares / 1e8) + " 亿股 · " + volume.tag : "");
    setMetric("sentiment-turnover", volume?.amount ? integer.format(volume.amount / 1e8) + " 亿元" : "—", "沪深 A 股");

    if (regime === "missing") {
      const missing = [];
      if (!row?.count) missing.push("主板涨跌家数");
      if (!row || row.total < 31) missing.push("申万一级行业收益");
      if (!row?.eventCoverage) missing.push("涨跌停事件");
      if (row?.volume.ratio == null) missing.push("全市场成交量或 20 日均量");
      append(reasonList, "li", "待齐数据 · " + missing.join("、"));
    } else {
      const {rising, total, stockShare, up, down, leading, focus} = row;
      append(reasonList, "li", "主板上涨 " + metricShare(stockShare) + "，申万一级行业 " + rising + "／" + total +
        " 上涨。收盘涨停 " + up + " 只、跌停 " + down + " 只。");
      if (regime === "broad" || regime === "broad-risk") {
        append(reasonList, "li", "个股和行业上涨广度均过线，成交量达到前 20 日均量的 90%。");
      }
      if (row.sealRisk) {
        const {median, drop} = row.sealRisk;
        const comparison = median === null ? "" : "，前 5 日封板率中位数为 " + metricShare(median) +
          (drop > 0 ? "，回落 " + decimal.format(drop * 100) + " 个百分点" : "");
        const warning = append(reasonList, "li", "封板偏弱。触及涨停 " + row.touches + " 只，收盘封住 " + up +
          " 只，炸板 " + (row.touches - up) + " 只，封板率 " + metricShare(row.sealRate) + comparison + "。");
        warning.dataset.sealRisk = "true";
      }
      if (regime === "freezing") append(reasonList, "li", down >= up ? "个股和行业广度处于低位，跌停家数不少于涨停。" :
        "个股和行业广度处于低位，成交量降至前 20 日均量的 85% 或以下。");
      if (regime === "mainline") append(reasonList, "li", leading.name + " 封板集中度达 " + metricShare(focus) +
        "，领先下一相对独立概念 " + decimal.format(row.margin * 100) + " 个百分点。");
      if (regime === "rotation") append(reasonList, "li", row.previousLeading.name + " → " + leading.name +
        "，当日共有 " + row.themes.length + " 个相对独立的活跃概念。");
      if (regime === "weak") append(reasonList, "li", "上涨面偏窄或跌停不少于涨停，广度与封板反馈需结合观察。");
      if (regime === "unclear") append(reasonList, "li", "上涨广度、概念集中度和题材切换信号均未达到对应门槛。");
      if (leading) {
        themeLink.hidden = false;
        themeLink.textContent = "查看 " + leading.name + " →";
      }
    }
    renderTrend(day);
  }

  for (const day of review.dates) {
    const row = snapshot(day);
    row.sealRisk = sealRisk(day, row);
    row.regime = classify(row);
    history.set(day, row);
  }

  const rules = byId("sentiment-rulebook");
  append(rules, "p", "量能倍数 = 沪深 A 股当日成交股数 ÷ 前 20 个交易日均量。1.15 倍及以上为放量，0.85 倍及以下为缩量，中间为平量。成交额以人民币计。广度与封板使用日常复盘的沪深主板口径。");
  append(rules, "p", "判定顺序为冰点、普涨、主线、轮动。冰点要求上涨股不超过 20%、上涨行业不超过 25%，且跌停不少于涨停或量能缩至 0.85 倍及以下。普涨要求上涨股至少 65%、上涨行业至少三分之二、涨停多于跌停、量能至少 0.90 倍。");
  append(rules, "p", "活跃概念至少有 3 只主板成分封涨停、成分封板率至少 5%、当日概念收益为正，且成分规模不超过主板有效行情股数的 20%。若两个概念重叠的封板股达到较小组的一半，保留排序更靠前的一个。概念封板占比按单概念封板股除以全市场主板涨停封板股计算。");
  append(rules, "p", "主线要求涨停多于跌停，领涨概念至少 6 股封板，封板占比至少 25%（缩量时 30%），领先下一相对独立概念至少 5 个百分点。轮动要求涨停多于跌停、上涨股至少 30%、至少两个相对独立的活跃概念，且领先概念和上一交易日不同。未达四类门槛的日期标为偏弱分化或分化待确认。");

  append(rules, "p", "封板风险按收盘涨停家数除以触及涨停家数计算。触板至少 20 只时，封板率低于 55%，或比此前 5 个交易日封板率中位数低至少 10 个百分点，视为封板偏弱。符合普涨条件的交易日会标为「普涨 · 封板偏弱」。");
  mountTimeline();

  byId("sentiment-theme-link").addEventListener("click", () => {
    const date = dateSelect.value;
    const code = history.get(date)?.leading?.code;
    if (code) document.dispatchEvent(new CustomEvent("quote-review:open-mainline", {detail: {date, code}}));
  });
  document.addEventListener("review-date-updated", render);
  render();
})();

