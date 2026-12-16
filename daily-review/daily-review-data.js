(() => {
  "use strict";

  const patterns = Object.freeze({
    one_price: "一字板",
    natural: "自然板",
    resealed: "开板回封",
    failed: "炸板"
  });
  const tagLabels = Object.freeze({
    "3d2b": "3 天 2 板",
    "4d3b": "4 天 3 板",
    "5d3b": "5 天 3 板",
    "5d4b": "5 天 4 板"
  });
  const groups = Object.freeze({ all: "全部板数", first: "首板", streak: "连板", ...tagLabels });
  const directionCodes = { "涨停": "up", "跌停": "down" };
  const patternCodes = {
    ...Object.fromEntries(Object.entries(patterns).map(([code, label]) => [label, code])),
    "待判定": "unknown"
  };
  const tagCodes = Object.fromEntries(
    Object.entries(tagLabels).map(([code, label]) => [label.replaceAll(" ", ""), code])
  );
  const englishColumns = {
    date: "trade_date", symbol: "symbol", direction: "direction", pattern: "pattern",
    sealed: "sealed", streak: "streak", height: "attempt_streak", tags: "window_tags",
    nextDate: "next_trade_date", nextStatus: "next_data_status", nextOpen: "next_open_return",
    nextHigh: "next_high_return", nextLow: "next_low_return", nextClose: "next_close_return",
    nextTouched: "next_touched", nextSealed: "next_sealed"
  };
  const chineseColumns = {
    date: "事件日", symbol: "证券代码", name: "证券简称", direction: "方向", pattern: "板型",
    height: "连板标签", tags: "几天几板标签", nextDate: "次日", nextOpen: "次日开盘涨跌幅(%)",
    nextHigh: "次日最高涨跌幅(%)", nextLow: "次日最低涨跌幅(%)", nextClose: "次日收盘涨跌幅(%)",
    nextTouched: "次日同向触板", nextSealed: "次日同向封板"
  };
  const optionalColumns = {
    industry: ["industry", "industry_sw_l1", "sw_l1_industry", "申万一级行业", "申万一级", "所属行业", "行业"],
    close: [
      "close", "event_close", "close_price", "close_yuan", "当日收盘价(元)", "收盘价(元)", "当日收盘价", "收盘价"
    ],
    volume: [
      "volume", "event_volume", "trade_volume", "volume_shares", "当日成交量(股)", "成交量(股)", "当日成交量", "成交量"
    ],
    amount: [
      "amount", "event_amount", "trade_amount", "amount_yuan", "当日成交额(元)", "成交额(元)", "当日成交额", "成交额"
    ],
    marketCap: [
      "marketCap", "market_cap", "total_market_cap", "market_cap_yuan",
      "当日总市值(元)", "总市值(元)", "当日总市值", "总市值"
    ],
    firstSealTime: [
      "firstSealTime", "first_seal_time", "first_limit_time", "首次封板时间", "首次封板时刻"
    ]
  };
  const optionalInputColumns = {
    ...optionalColumns,
    firstUpSealTime: [
      "first_up_seal_time", "first_up_limit_time", "first_limit_up_time", "首次涨停时间", "首次涨停时刻", "首次涨停封板时间"
    ],
    firstDownSealTime: [
      "first_down_seal_time", "first_down_limit_time", "first_limit_down_time", "首次跌停时间", "首次跌停时刻", "首次跌停封板时间"
    ]
  };
  const returnKeys = ["nextOpen", "nextHigh", "nextLow", "nextClose"];
  const nextValueKeys = [...returnKeys, "nextTouched", "nextSealed"];
  const failureSuffix = "尝试失败";

  function csvRecords(text) {
    const records = [];
    const input = text.replace(/^\uFEFF/, "");
    let fields = [];
    let field = "";
    let quoted = false;
    let closed = false;
    let line = 1;
    let recordLine = 1;

    function endField() {
      fields.push(field);
      field = "";
      closed = false;
    }

    function endRecord() {
      endField();
      if (fields.length > 1 || fields[0].trim()) {
        records.push({ fields, line: recordLine });
      }
      fields = [];
    }

    for (let index = 0; index < input.length; index += 1) {
      const character = input[index];
      if (character === "\r" || character === "\n") {
        const newline = character === "\r" && input[index + 1] === "\n" ? "\r\n" : character;
        index += newline.length - 1;
        if (quoted) {
          field += newline;
        } else {
          endRecord();
          recordLine = line + 1;
        }
        line += 1;
      } else if (quoted) {
        if (character !== '"') {
          field += character;
        } else if (input[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          quoted = false;
          closed = true;
        }
      } else if (character === ",") {
        endField();
      } else if (closed || (character === '"' && field.length)) {
        throw new Error("CSV 第 " + line + " 行的引号格式有误。");
      } else if (character === '"') {
        quoted = true;
      } else {
        field += character;
      }
    }
    if (quoted) throw new Error("CSV 第 " + recordLine + " 行的引号缺少结尾。");
    endRecord();
    return records;
  }

  function requireDate(value, label) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
      throw new Error(label + "应使用 YYYY-MM-DD。");
    }
    const date = new Date(value + "T00:00:00Z");
    if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
      throw new Error(label + "无效。");
    }
    return value;
  }

  function requireInteger(value, minimum, label) {
    const integer = Number(value);
    if (!/^\d+$/.test(value) || !Number.isSafeInteger(integer) || integer < minimum) {
      throw new Error(label + "无效。");
    }
    return integer;
  }

  function parseBoolean(value, label) {
    if (!value) return null;
    const normalized = value.toLowerCase();
    if (["true", "1", "是"].includes(normalized)) return true;
    if (["false", "0", "否"].includes(normalized)) return false;
    throw new Error(label + "应为 True、False 或留空。");
  }

  function parseNumber(value, label, description) {
    if (!value) return null;
    const number = Number(value);
    if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value) || !Number.isFinite(number)) {
      throw new Error(label + description);
    }
    return number === 0 ? 0 : number;
  }

  function normalizeSealTime(value) {
    if (value == null || value === "") return null;
    const text = String(value).trim();
    const parts = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(text) ||
      /^(\d{1,2})(\d{2})(\d{2})$/.exec(text);
    if (!parts) return null;
    const [, hour, minute, second = "00"] = parts;
    if (Number(hour) > 23 || Number(minute) > 59 || Number(second) > 59) return null;
    return hour.padStart(2, "0") + ":" + minute + ":" + second;
  }

  function canonicalPattern(pattern) {
    return pattern === "unknown" || pattern === "待判定" ? "natural" : pattern;
  }

  function canonicalEvent(event) {
    const pattern = canonicalPattern(event.pattern);
    return {
      ...event,
      pattern,
      naturalByRule: pattern === "natural" && (pattern !== event.pattern || event.naturalByRule === true),
      firstSealTime: normalizeSealTime(event.firstSealTime ?? event.first_seal_time)
    };
  }

  function parseTags(value, isChinese, sealed) {
    const tags = new Set();
    for (const label of value ? value.split("|") : []) {
      let code = label.trim();
      if (isChinese) {
        const failed = code.endsWith(failureSuffix);
        if (failed === sealed) throw new Error("几天几板标签与封板状态不一致。");
        if (failed) code = code.slice(0, -failureSuffix.length);
        code = tagCodes[code.replace(/\s/g, "")];
      }
      if (!Object.hasOwn(tagLabels, code)) throw new Error("几天几板标签无效。");
      tags.add(code);
    }
    return Object.keys(tagLabels).filter((code) => tags.has(code));
  }

  function normalizeEvent(get, columns, isChinese) {
    const date = requireDate(get("date"), "事件日");
    const symbol = get("symbol").toUpperCase();
    if (!/^\d{6}\.(?:SH|SZ)$/.test(symbol)) throw new Error("证券代码应为六位数字加 .SH 或 .SZ。");

    const direction = isChinese ? directionCodes[get("direction")] : get("direction");
    if (direction !== "up" && direction !== "down") throw new Error("涨跌方向无效。");
    const sourcePattern = isChinese ? patternCodes[get("pattern")] : get("pattern");
    const pattern = canonicalPattern(sourcePattern);
    if (!Object.hasOwn(patterns, pattern)) throw new Error("板型无效。");
    const sealed = pattern !== "failed";
    let height;
    if (isChinese) {
      const label = get("height");
      const failed = label.endsWith(failureSuffix);
      if (failed === sealed) throw new Error("连板标签与封板状态不一致。");
      const base = failed ? label.slice(0, -failureSuffix.length) : label;
      const match = /^(\d+)连板$/.exec(base);
      if (base === "首板") {
        height = 1;
      } else if (match) {
        height = requireInteger(match[1], 2, "连板高度");
      } else {
        throw new Error("连板标签无效。");
      }
    } else {
      height = requireInteger(get("height"), 1, "尝试板数");
      const streak = requireInteger(get("streak"), 0, "实际连板数");
      if (parseBoolean(get("sealed"), "封板状态") !== sealed || streak !== (sealed ? height : 0)) {
        throw new Error("板型、封板状态和连板数不一致。");
      }
    }
    const tags = parseTags(get("tags"), isChinese, sealed);
    const nextDate = get("nextDate") ? requireDate(get("nextDate"), "次日") : null;
    if (nextDate && nextDate <= date) throw new Error("次日应晚于事件日。");
    const nextStatusValue = get("nextStatus");
    if (nextStatusValue && !["quote", "no_quote", "pending"].includes(nextStatusValue)) {
      throw new Error("次日行情状态无效。");
    }

    const returns = Object.fromEntries(returnKeys.map((key) => [
      key, parseNumber(get(key), columns[key], "应为数值百分比。")
    ]));
    const nextTouched = parseBoolean(get("nextTouched"), "次日同向触板");
    const nextSealed = parseBoolean(get("nextSealed"), "次日同向封板");
    if (nextSealed === true && nextTouched === false) throw new Error("次日封板和触板记录不一致。");

    const hasOutcome = nextTouched !== null || nextSealed !== null ||
      returnKeys.some((key) => returns[key] !== null);
    if ((hasOutcome || nextStatusValue === "quote" || nextStatusValue === "no_quote") && !nextDate) {
      throw new Error("次日记录缺少日期。");
    }
    if (hasOutcome && (nextStatusValue === "pending" || nextStatusValue === "no_quote")) {
      throw new Error("次日行情状态与次日指标不一致。");
    }

    const industry = get("industry") || null;
    const close = parseNumber(get("close"), "当日收盘价", "应为有限数值，单位为元。");
    const volume = parseNumber(get("volume"), "当日成交量", "应为有限数值，单位为股。");
    const amount = parseNumber(get("amount"), "当日成交额", "应为有限数值，单位为元。");
    const marketCap = parseNumber(get("marketCap"), "当日总市值", "应为有限数值，单位为元。");
    if (marketCap !== null && marketCap <= 0) throw new Error("当日总市值应大于零。");
    if (close !== null && close <= 0) throw new Error("当日收盘价应大于零。");
    if ((volume !== null && volume < 0) || (amount !== null && amount < 0)) {
      throw new Error("当日成交量和成交额应为非负数。");
    }
    const timeText = get("firstSealTime") || get(direction === "up" ? "firstUpSealTime" : "firstDownSealTime");
    const firstSealTime = normalizeSealTime(timeText);
    if (timeText && !firstSealTime) throw new Error("首次封板时间应为有效的 HH:mm、HH:mm:ss 或 HHmmss。");
    return {
      date, symbol, name: get("name"), industry, close, volume, amount, marketCap, firstSealTime,
      direction, pattern, naturalByRule: sourcePattern !== pattern, sealed, height, tags, nextDate,
      ...returns, nextTouched, nextSealed, nextStatus: nextStatusValue || (hasOutcome ? "quote" : null)
    };
  }

  function eventKey(event) {
    return [event.date, event.symbol, event.direction].join("/");
  }

  function parseCsv(text) {
    if (typeof text !== "string") throw new Error("请选择 UTF-8 编码的 CSV。");
    const rows = csvRecords(text);
    if (rows.length === 0) throw new Error("CSV 文件为空。");
    const header = rows[0].fields.map((field) => field.trim().replaceAll("（", "(").replaceAll("）", ")"));
    const indexes = new Map(header.map((field, index) => [field, index]));
    if (indexes.size !== header.length) throw new Error("CSV 表头有重复字段。");
    const isChinese = indexes.has(chineseColumns.date);
    const columns = isChinese ? chineseColumns : englishColumns;
    const missing = Object.values(columns).filter((column) => !indexes.has(column));
    if (missing.length) throw new Error("CSV 缺少字段 " + missing.join("、") + "。");
    if (rows.length === 1) throw new Error("CSV 里没有涨跌停明细。");
    const optionalIndexes = Object.fromEntries(Object.entries(optionalInputColumns).map(([key, aliases]) => [
      key, aliases.filter((alias) => indexes.has(alias)).map((alias) => indexes.get(alias))
    ]));

    const events = new Map();
    for (const row of rows.slice(1)) {
      try {
        if (row.fields.length !== header.length) throw new Error("字段数量与表头不一致。");
        const get = (key) => {
          if (Object.hasOwn(optionalIndexes, key)) {
            return optionalIndexes[key].map((index) => row.fields[index].trim()).find(Boolean) || "";
          }
          const column = columns[key] || (key === "name" ? "name" : "");
          return row.fields[indexes.get(column)]?.trim() || "";
        };
        const event = normalizeEvent(get, columns, isChinese);
        const key = eventKey(event);
        const previous = events.get(key);
        if (previous && JSON.stringify(previous) !== JSON.stringify(event)) {
          throw new Error("同一事件的记录互相冲突 " + key + "。");
        }
        events.set(key, event);
      } catch (error) {
        throw new Error("CSV 第 " + row.line + " 行，" + error.message);
      }
    }
    return Array.from(events.values());
  }

  function mergeEvents(existing, incoming) {
    const merged = new Map(existing.map(canonicalEvent).map((event) => [eventKey(event), event]));
    for (const source of incoming) {
      const event = canonicalEvent(source);
      const key = eventKey(event);
      const previous = merged.get(key);
      if (!previous) {
        merged.set(key, event);
        continue;
      }
      const updated = { ...event, name: event.name || previous.name };
      for (const field of Object.keys(optionalColumns)) {
        updated[field] = event[field] ?? previous[field] ?? null;
      }
      const sameFollowUp = !event.nextDate || event.nextDate === previous.nextDate;
      const incomingUnobserved = !event.nextStatus || event.nextStatus === "pending";
      const previousObserved = ["quote", "no_quote"].includes(previous.nextStatus) ||
        nextValueKeys.some((field) => previous[field] != null);
      const preserveFollowUp = sameFollowUp && incomingUnobserved && previousObserved;
      if (preserveFollowUp) {
        for (const field of ["nextDate", "nextStatus", ...nextValueKeys]) {
          updated[field] = previous[field];
        }
      }
      if (!previous.naturalByRule && Object.hasOwn(patterns, previous.pattern) &&
          (event.naturalByRule || preserveFollowUp)) {
        for (const field of ["pattern", "naturalByRule", "sealed", "height", "tags"]) {
          updated[field] = previous[field];
        }
      }
      merged.set(key, updated);
    }
    return Array.from(merged.values()).sort((left, right) =>
      right.date.localeCompare(left.date) ||
      left.symbol.localeCompare(right.symbol) ||
      left.direction.localeCompare(right.direction)
    );
  }

  function rate(hits, valid) {
    return { hits, valid, pct: valid ? hits / valid * 100 : null };
  }

  function summarize(events) {
    const closes = [];
    let sealedCount = 0;
    let touchHits = 0;
    let touchValid = 0;
    let sealHits = 0;
    let sealValid = 0;
    for (const event of events) {
      sealedCount += Number(event.sealed);
      if (Number.isFinite(event.nextClose)) closes.push(event.nextClose);
      if (typeof event.nextTouched === "boolean") {
        touchValid += 1;
        touchHits += Number(event.nextTouched);
      }
      if (typeof event.nextSealed === "boolean") {
        sealValid += 1;
        sealHits += Number(event.nextSealed);
      }
    }
    closes.sort((left, right) => left - right);
    const middle = Math.floor(closes.length / 2);
    let medianClose = null;
    if (closes.length) {
      medianClose = closes.length % 2 ? closes[middle] : closes[middle - 1] / 2 + closes[middle] / 2;
    }
    return {
      count: events.length, sealedCount, failedCount: events.length - sealedCount, unknownCount: 0,
      medianClose, closeValid: closes.length,
      nextTouch: rate(touchHits, touchValid), nextSeal: rate(sealHits, sealValid)
    };
  }

  window.QuoteReviewData = Object.freeze({
    canonicalEvent, normalizeSealTime, parseCsv, mergeEvents, summarize, groups, patterns, tagLabels
  });
})();
