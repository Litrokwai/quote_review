(() => {
  "use strict";

  function pairStatistics(dates, anchorAt, peerAt, includePoints) {
    const minCount = Math.max(2, Math.ceil(dates.length * .8));
    let validCount = 0;
    let anchorAverage = 0;
    let peerAverage = 0;
    let anchorVariance = 0;
    let peerVariance = 0;
    let covariance = 0;
    let anchorGrowth = 1;
    let peerGrowth = 1;
    const points = [];

    for (const [index, date] of dates.entries()) {
      const anchor = anchorAt(index);
      const peer = peerAt(index);
      if (!Number.isFinite(anchor) || !Number.isFinite(peer)) {
        if (includePoints) points.push({ date, anchor: null, peer: null });
        continue;
      }
      validCount += 1;
      const anchorDelta = anchor - anchorAverage;
      const peerDelta = peer - peerAverage;
      anchorAverage += anchorDelta / validCount;
      peerAverage += peerDelta / validCount;
      anchorVariance += anchorDelta * (anchor - anchorAverage);
      peerVariance += peerDelta * (peer - peerAverage);
      covariance += anchorDelta * (peer - peerAverage);
      anchorGrowth *= 1 + anchor / 100;
      peerGrowth *= 1 + peer / 100;
      if (includePoints) points.push({ date, anchor: (anchorGrowth - 1) * 100, peer: (peerGrowth - 1) * 100 });
    }

    let correlation = null;
    if (validCount >= minCount && anchorVariance > 0 && peerVariance > 0) {
      correlation = Math.max(-1, Math.min(1, covariance / Math.sqrt(anchorVariance * peerVariance)));
    }
    return {
      correlation, validCount, minCount, points,
      returnPct: validCount ? (anchorGrowth - 1) * 100 : null,
      peerReturnPct: validCount ? (peerGrowth - 1) * 100 : null
    };
  }

  function median(values) {
    if (!values.length) return null;
    values.sort((left, right) => left - right);
    const middle = Math.floor(values.length / 2);
    return values.length % 2 ? values[middle] : (values[middle - 1] + values[middle]) / 2;
  }

  function sealCoverage(eligibleWindow, intervals, sealedMembers) {
    const unavailable = { eligibleStockCount: null, coverageRate: null };
    if (!eligibleWindow || !Array.isArray(intervals)) return unavailable;

    const { start, stop, calendarLength } = eligibleWindow;
    const eligibleStocks = new Set();
    for (const interval of intervals) {
      if (!Array.isArray(interval) || interval.length !== 3) return unavailable;
      const [symbol, first, lastExclusive] = interval;
      if (typeof symbol !== "string" || !symbol || !Number.isInteger(first) ||
          !Number.isInteger(lastExclusive) || first < 0 || lastExclusive <= first ||
          lastExclusive > calendarLength) return unavailable;
      if (first < stop && lastExclusive > start) eligibleStocks.add(symbol);
    }
    if (!eligibleStocks.size || sealedMembers.some((symbol) => !eligibleStocks.has(symbol))) return unavailable;
    return { eligibleStockCount: eligibleStocks.size, coverageRate: sealedMembers.length / eligibleStocks.size };
  }

  function scope(stockData, factorData, conceptMembership, conceptReturns, end, days, eligible) {
    const calendar = factorData.dates;
    const endIndex = calendar.indexOf(end);
    const startIndex = Math.max(0, endIndex - days + 1);
    const dates = endIndex >= 0 && Number.isInteger(days) && days > 0 ? calendar.slice(startIndex, endIndex + 1) : [];
    let eligibleWindow = null;
    if (dates.length && dates.length === days && Array.isArray(eligible?.dates)) {
      const start = eligible.dates.indexOf(dates[0]);
      if (start >= 0 && dates.every((date, index) => eligible.dates[start + index] === date)) {
        eligibleWindow = { start, stop: start + dates.length, calendarLength: eligible.dates.length };
      }
    }
    const dateSet = new Set(dates);
    const events = factorData.events.filter((event) => dateSet.has(event.date));
    const stockIndex = new Map(stockData.dates.map((date, index) => [date, index]));
    const themeIndex = new Map(conceptReturns.dates.map((date, index) => [date, index]));
    const offsets = dates.map((date) => ({ stock: stockIndex.get(date), theme: themeIndex.get(date) }));
    const membershipByStock = new Map();

    function membershipIntervals(symbol, code) {
      if (!membershipByStock.has(symbol)) {
        const intervals = stockData.stocks[symbol]?.memberships;
        const byConcept = Array.isArray(intervals) ? new Map() : null;
        for (const interval of intervals || []) {
          const rows = byConcept.get(interval[0]) || [];
          rows.push(interval);
          byConcept.set(interval[0], rows);
        }
        membershipByStock.set(symbol, byConcept);
      }
      const byConcept = membershipByStock.get(symbol);
      return byConcept ? byConcept.get(code) || [] : null;
    }

    function compareTheme(code, symbol, includePoints = true) {
      const stock = stockData.stocks[symbol];
      const theme = conceptReturns.concepts[code];
      const weights = stockData.conceptWeights[code];
      const intervals = membershipIntervals(symbol, code);
      return pairStatistics(dates,
        (index) => stock?.returns[offsets[index].stock],
        (index) => {
          const offset = offsets[index];
          const day = dates[index];
          const themeReturn = theme?.returns[offset.theme];
          const ownWeight = stock?.caps[offset.stock];
          if (!Number.isFinite(themeReturn) || !Number.isFinite(ownWeight) || ownWeight <= 0) return themeReturn;
          if (!intervals) return null;
          const contributes = intervals.some(([, starts, ends]) => starts <= day && (!ends || day < ends));
          if (!contributes) return themeReturn;

          const totalWeight = weights?.[offset.stock];
          const ownReturn = stock.returns[offset.stock];
          if (!Number.isFinite(totalWeight) || !Number.isFinite(ownReturn)) return null;
          const otherWeight = totalWeight - ownWeight;
          if (otherWeight <= Math.max(totalWeight, ownWeight) * Number.EPSILON) return null;
          return (totalWeight * themeReturn - ownWeight * ownReturn) / otherWeight;
        }, includePoints);
    }

    function compareStocks(symbol, peer, includePoints = true) {
      const anchor = stockData.stocks[symbol]?.returns;
      const other = stockData.stocks[peer]?.returns;
      return pairStatistics(dates,
        (index) => anchor?.[offsets[index].stock],
        (index) => other?.[offsets[index].stock],
        includePoints);
    }

    function stockName(symbol) {
      return stockData.stocks[symbol]?.name || factorData.securities[symbol]?.name || symbol;
    }

    const themeGroups = new Map();
    for (const event of events) {
      const codes = conceptMembership.membersByDate[event.date]?.[event.symbol] || [];
      for (const code of new Set(codes)) {
        if (!themeGroups.has(code)) {
          themeGroups.set(code, { sealCount: 0, touchCount: 0, stocks: new Map() });
        }
        const theme = themeGroups.get(code);
        if (!theme.stocks.has(event.symbol)) theme.stocks.set(event.symbol, { sealCount: 0, touchCount: 0 });
        const stock = theme.stocks.get(event.symbol);
        theme.touchCount += 1;
        stock.touchCount += 1;
        if (event.sealed) {
          theme.sealCount += 1;
          stock.sealCount += 1;
        }
      }
    }

    const themes = [];
    const themesByCode = new Map();
    for (const [code, group] of themeGroups) {
      if (!group.sealCount) continue;
      const memberRows = [];
      for (const [symbol, counts] of group.stocks) {
        if (!counts.sealCount) continue;
        const pair = compareTheme(code, symbol, false);
        memberRows.push({
          symbol, name: stockName(symbol), ...counts, correlation: pair.correlation,
          validCount: pair.validCount, returnPct: pair.returnPct, themeReturnPct: pair.peerReturnPct
        });
      }
      memberRows.sort((left, right) => right.sealCount - left.sealCount ||
        (right.correlation ?? -Infinity) - (left.correlation ?? -Infinity) ||
        left.symbol.localeCompare(right.symbol));
      const correlations = memberRows.map((row) => row.correlation).filter(Number.isFinite);
      const series = conceptReturns.concepts[code]?.returns;
      let growth = 1;
      let returnValidCount = 0;
      for (const offset of offsets) {
        const value = series?.[offset.theme];
        if (!Number.isFinite(value)) continue;
        growth *= 1 + value / 100;
        returnValidCount += 1;
      }
      const members = memberRows.map((row) => row.symbol);
      const coverage = sealCoverage(eligibleWindow, eligible?.members?.[code], members);
      const theme = {
        code, name: conceptMembership.concepts[code] || conceptReturns.concepts[code]?.name || code,
        stocks: memberRows.length, sealCount: group.sealCount, touchCount: group.touchCount,
        validCorrelationCount: correlations.length, medianCorrelation: median(correlations),
        returnPct: returnValidCount ? (growth - 1) * 100 : null, returnValidCount,
        members, memberRows, ...coverage
      };
      themes.push(theme);
      themesByCode.set(code, theme);
    }
    themes.sort((left, right) => right.stocks - left.stocks || right.sealCount - left.sealCount ||
      right.touchCount - left.touchCount || left.code.localeCompare(right.code));

    function stockPeers(code, symbol) {
      const rows = [];
      for (const peer of themesByCode.get(code)?.members || []) {
        if (peer === symbol) continue;
        const pair = compareStocks(symbol, peer, false);
        if (!(pair.correlation > 0)) continue;
        rows.push({
          symbol: peer, name: stockName(peer), correlation: pair.correlation,
          validCount: pair.validCount, returnPct: pair.returnPct, peerReturnPct: pair.peerReturnPct
        });
      }
      return rows.sort((left, right) => right.correlation - left.correlation ||
        right.validCount - left.validCount || left.symbol.localeCompare(right.symbol));
    }

    return { dates, events, themes, compareTheme, compareStocks, stockPeers };
  }

  window.MainlineAnalytics = Object.freeze({ scope });
})();
