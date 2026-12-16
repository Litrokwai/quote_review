(() => {
  "use strict";
  const data = JSON.parse(document.getElementById("seal-orders-data").textContent);
  const number = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 2 });
  const percent = new Intl.NumberFormat("zh-CN", { style: "percent", maximumFractionDigits: 2 });

  function compact(value, unit) {
    if (!Number.isFinite(value)) return "—";
    if (Math.abs(value) >= 1e8) return number.format(value / 1e8) + " 亿" + unit;
    if (Math.abs(value) >= 1e4) return number.format(value / 1e4) + " 万" + unit;
    return number.format(value) + (unit ? " " + unit : "");
  }

  function get(day, symbol, direction) {
    return data.orders[day + "|" + symbol + "|" + direction];
  }

  function stats(order, turnover) {
    return [
      data.metadata.volumeUnit && Number.isFinite(order?.volume)
        ? compact(order.volume, data.metadata.volumeUnit)
        : Number.isFinite(order?.volume) ? number.format(order.volume) + "（原值）" : "—",
      compact(order?.amount, "元"),
      compact(order?.maxAmount, "元"),
      Number.isFinite(order?.amount) && turnover > 0 ? percent.format(order.amount / turnover) : "—",
    ];
  }

  function appendCells(row, order, turnover, labels) {
    for (const value of stats(order, turnover)) {
      const cell = row.insertCell();
      cell.className = "num seal-column";
      cell.textContent = value;
      if (labels) cell.title = labels;
    }
  }

  const note = data.metadata.volumeUnit ? "封单量以股计，金额以元计。日榜采集时点待核，缺值显示「—」。"
    : "封单量显示榜单原始值，单位待核。封单金额以元计，缺值显示「—」。";
  window.SealOrders = { get, stats, compact, appendCells, note };
})();
