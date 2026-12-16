(() => {
  "use strict";

  const byId = (id) => document.getElementById(id);
  const dateSelect = byId("review-date");
  const note = byId("review-daily-note");
  if (!dateSelect || !note) return;

  const read = (id) => JSON.parse(byId(id).textContent);
  const review = read("embedded-data");
  const breadth = read("market-breadth-data");
  const market = read("market-daily-returns");
  const count = new Intl.NumberFormat("zh-CN");
  const share = new Intl.NumberFormat("zh-CN", { style: "percent", maximumFractionDigits: 1 });
  const signedShare = new Intl.NumberFormat("zh-CN", {
    style: "percent", minimumFractionDigits: 2, maximumFractionDigits: 2, signDisplay: "exceptZero"
  });
  const cachedNotes = new Map();
  const keyPrefix = "quote-review.daily-note.v1.";
  const noteStatus = byId("review-daily-note-status");
  let activeDay = null;

  function comparisonText(breadthNet, indexReturn) {
    if (!Number.isFinite(breadthNet) || !Number.isFinite(indexReturn)) return "";
    if (!breadthNet || !indexReturn) return " · 一侧持平";
    return Math.sign(breadthNet) === Math.sign(indexReturn) ? " · 广度同向" : " · 广度背离";
  }

  function setMetric(id, wins, observed) {
    const element = byId(id);
    element.textContent = observed ? share.format(wins / observed) : "—";
    if (observed) {
      const sample = document.createElement("small");
      sample.textContent = count.format(wins) + "/" + count.format(observed);
      element.append(sample);
    }
  }

  function renderEnvironment(day) {
    const row = breadth.days[day];
    const indexReturn = market.benchmarks["000001.SH"]?.returns[market.dates.indexOf(day)];
    const marketLine = byId("review-environment-market");
    marketLine.textContent = Number.isFinite(indexReturn) ? "上证 " + signedShare.format(indexReturn / 100) +
      comparisonText(row ? row.up - row.down : null, indexReturn) : "当日上证行情暂缺";
    marketLine.dataset.sign = indexReturn > 0 ? "up" : indexReturn < 0 ? "down" : "";
    byId("review-environment-breadth").textContent = row ?
      "上涨 " + count.format(row.up) + " · 下跌 " + count.format(row.down) + " · 平盘 " + count.format(row.flat) :
      "缺少当日主板涨跌家数";

    const previousDay = breadth.dates[breadth.dates.indexOf(day) - 1];
    const cohort = review.events.filter((event) => event.date === previousDay && event.nextDate === day &&
      event.direction === "up" && event.sealed);
    const returns = cohort.filter((event) => Number.isFinite(event.nextClose));
    const outcomes = cohort.filter((event) => typeof event.nextSealed === "boolean");
    setMetric("review-environment-red", returns.filter((event) => event.nextClose > 0).length, returns.length);
    setMetric("review-environment-repeat", outcomes.filter((event) => event.nextSealed).length, outcomes.length);
    byId("review-environment-sample").textContent = cohort.length ?
      previousDay + " 涨停封板 " + count.format(cohort.length) + " 只 · 按当日有效结果计算" :
      "暂无上一交易日的可匹配封板样本";
  }

  function openNote(day) {
    if (day === activeDay) return;
    activeDay = day;
    note.disabled = !day;
    note.value = "";
    noteStatus.textContent = day ? "仅保存到当前浏览器。" : "请选择交易日。";
    if (!day) return;
    if (cachedNotes.has(day)) {
      note.value = cachedNotes.get(day);
      return;
    }
    try {
      note.value = window.localStorage.getItem(keyPrefix + day) || "";
    } catch {
      noteStatus.textContent = "浏览器存储不可用，当前笔记仅在打开页面期间保留。";
    }
  }

  function render(day) {
    const selectedDay = day || dateSelect.value;
    renderEnvironment(selectedDay);
    window.DailyMainlines?.renderOverview(selectedDay);
    openNote(selectedDay);
  }

  note.addEventListener("input", () => {
    if (!activeDay) return;
    try {
      if (note.value) window.localStorage.setItem(keyPrefix + activeDay, note.value);
      else window.localStorage.removeItem(keyPrefix + activeDay);
      cachedNotes.delete(activeDay);
      if (noteStatus.textContent !== "已保存到当前浏览器。") noteStatus.textContent = "已保存到当前浏览器。";
    } catch {
      cachedNotes.set(activeDay, note.value);
      noteStatus.textContent = "浏览器存储不可用，当前笔记仅在打开页面期间保留。";
    }
  });

  document.addEventListener("review-date-updated", () => render(dateSelect.value));
  window.ReviewOverview = { render };
  render(dateSelect.value);
})();
