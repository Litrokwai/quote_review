(() => {
  "use strict";

  const rollingDays = 60;

  function correlation(left, right, end, windowSize) {
    const start = end - windowSize + 1;
    let n = 0;
    let averageLeft = 0;
    let averageRight = 0;
    let varianceLeft = 0;
    let varianceRight = 0;
    let covariance = 0;
    for (let index = Math.max(0, start); index <= end; index += 1) {
      const leftValue = left[index];
      const rightValue = right[index];
      if (!Number.isFinite(leftValue) || !Number.isFinite(rightValue)) continue;
      n += 1;
      const leftDelta = leftValue - averageLeft;
      const rightDelta = rightValue - averageRight;
      averageLeft += leftDelta / n;
      averageRight += rightDelta / n;
      varianceLeft += leftDelta * (leftValue - averageLeft);
      varianceRight += rightDelta * (rightValue - averageRight);
      covariance += leftDelta * (rightValue - averageRight);
    }
    const required = Math.max(2, Math.ceil(windowSize * 0.8));
    if (start < 0 || n < required || varianceLeft <= 0 || varianceRight <= 0) {
      return { correlation: null, n };
    }
    const coefficient = covariance / Math.sqrt(varianceLeft * varianceRight);
    return { correlation: Math.max(-1, Math.min(1, coefficient)), n };
  }

  function hasWindow(data, endIndex, windowSize) {
    return Number.isInteger(endIndex) && endIndex >= 0 && endIndex < data.dates.length &&
      Number.isInteger(windowSize) && windowSize >= 2;
  }

  function rank(data, anchorCode, endIndex, windowSize) {
    const anchor = data.concepts[anchorCode];
    if (!anchor || !hasWindow(data, endIndex, windowSize)) return [];
    const ranked = [];
    for (const [code, series] of Object.entries(data.concepts)) {
      if (code === anchorCode) continue;
      const result = correlation(anchor.returns, series.returns, endIndex, windowSize);
      if (result.correlation !== null) ranked.push({ code, name: series.name, ...result });
    }
    return ranked.sort((left, right) => right.correlation - left.correlation ||
      right.n - left.n || left.code.localeCompare(right.code));
  }

  function compare(data, anchorCode, peerCode, endIndex, windowSize) {
    const anchor = data.concepts[anchorCode];
    const peer = data.concepts[peerCode];
    if (!anchor || !peer || !hasWindow(data, endIndex, windowSize)) {
      return { current: { correlation: null, n: 0 }, start: null, end: null, rolling: [], performance: [] };
    }

    const startIndex = Math.max(0, endIndex - windowSize + 1);
    const rolling = [];
    for (let index = Math.max(0, endIndex - rollingDays + 1); index <= endIndex; index += 1) {
      rolling.push({ date: data.dates[index], ...correlation(anchor.returns, peer.returns, index, windowSize) });
    }

    const performance = [];
    let anchorValue = 1;
    let peerValue = 1;
    for (let index = startIndex; index <= endIndex; index += 1) {
      const left = anchor.returns[index];
      const right = peer.returns[index];
      if (!Number.isFinite(left) || !Number.isFinite(right)) {
        performance.push({ date: data.dates[index], anchor: null, peer: null });
        continue;
      }
      anchorValue *= 1 + left / 100;
      peerValue *= 1 + right / 100;
      performance.push({
        date: data.dates[index],
        anchor: (anchorValue - 1) * 100,
        peer: (peerValue - 1) * 100,
      });
    }
    const { correlation: currentCorrelation, n } = rolling[rolling.length - 1];
    return {
      current: { correlation: currentCorrelation, n },
      start: data.dates[startIndex],
      end: data.dates[endIndex],
      rolling,
      performance,
    };
  }

  window.ConceptRelations = Object.freeze({ rank, compare });
})();
