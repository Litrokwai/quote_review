"""按历史成分和流通市值计算个股与行业、概念跟随所需的收益汇总。"""

import json
from bisect import bisect_left, bisect_right
from collections import defaultdict
from math import isfinite
from pathlib import Path


IPO_WARMUP_SESSIONS = 20


def ipo_warmup_intervals(
    stock_profiles: dict[str, dict], trading_calendar: list[str], days: list[str],
) -> dict[str, list[str]]:
    intervals = {}
    first_day, last_day = days[0], days[-1]
    if not trading_calendar or trading_calendar[0] > first_day or trading_calendar[-1] < last_day:
        raise ValueError("个股行业与概念跟随：上市观察期日历未覆盖分析区间")
    for symbol, profile in stock_profiles.items():
        list_date = profile.get("listDate")
        if not list_date or list_date < trading_calendar[0] or list_date > last_day:
            continue
        start = bisect_left(trading_calendar, list_date)
        stop = min(start + IPO_WARMUP_SESSIONS - 1, len(trading_calendar) - 1)
        first_excluded, last_excluded = trading_calendar[start], trading_calendar[stop]
        if first_excluded <= last_day and last_excluded >= first_day:
            intervals[symbol] = [first_excluded, last_excluded]
    return intervals


def build_stock_driver(
    input_path: Path, similarity: dict, *, stock_profiles: dict[str, dict], trading_calendar: list[str],
    driver_history: dict | None = None,
) -> dict:
    payload = {
        "dates": [], "groups": {}, "members": {}, "weights": {},
        "ipoWarmup": {"sessions": IPO_WARMUP_SESSIONS, "bySymbol": {}},
    }
    if not input_path.is_file():
        return payload

    inputs = json.loads(input_path.read_text(encoding="utf-8-sig"))
    stock_returns = similarity["returns"]
    payload["history"] = {symbol: changes for symbol, changes in (driver_history or {}).items()
                          if symbol in stock_returns}
    calendar = similarity["dates"]
    first = max(1, bisect_left(calendar, inputs["first"]))
    stop = bisect_right(calendar, inputs["last"])
    days = calendar[first:stop]
    if not days:
        return payload
    payload["dates"] = days
    warmup_intervals = ipo_warmup_intervals(stock_profiles, trading_calendar, days)
    payload["ipoWarmup"]["bySymbol"] = warmup_intervals

    symbols = {symbol.split(".", 1)[0]: symbol for symbol in stock_returns}
    memberships = defaultdict(lambda: defaultdict(set))
    definitions = {}
    concept_memberships = (
        (stock, code, name, 0, begin, end) for stock, code, name, begin, end in inputs["memberships"]
    )
    for membership_rows in (concept_memberships, inputs["industries"]):
        for stock, code, name, level, begin, end in membership_rows:
            if stock not in symbols:
                continue
            if definitions.setdefault(code, (name, level)) != (name, level):
                raise ValueError(f"个股行业与概念跟随：代码定义冲突 {code}")
            memberships[symbols[stock]][code].add((begin, end))

    payload["groups"] = groups = {
        code: {"name": name, "level": level, "days": [None] * len(days)}
        for code, (name, level) in sorted(definitions.items())
    }
    weights = payload["weights"]
    for symbol, intervals_by_code in sorted(memberships.items()):
        payload["members"][symbol] = sorted(
            ((code, begin, end) for code, intervals in intervals_by_code.items() for begin, end in intervals),
            key=lambda item: (item[0], item[1], item[2] or ""),
        )
        weights[symbol] = [None] * len(days)

    for offset, day in enumerate(days):
        index = first + offset
        previous_day = calendar[index - 1]
        float_caps = inputs["floatCaps"].get(previous_day)
        if not float_caps:
            raise ValueError(f"个股行业与概念跟随：缺少 {previous_day} 流通市值")
        for stock, cap in float_caps.items():
            symbol = symbols.get(stock)
            if symbol not in memberships or cap is None or not isfinite(cap) or cap <= 0:
                continue
            warmup = warmup_intervals.get(symbol)
            if warmup and warmup[0] <= day <= warmup[1]:
                continue
            change = stock_returns[symbol][index]
            if change is None or not isfinite(change):
                continue
            # 亿元单位便于减少页面数据体积，汇总和剔除个股使用同一权重。
            weight = cap / 100_000_000
            weights[symbol][offset] = weight
            weighted_change = weight * change
            for code, intervals in memberships[symbol].items():
                if not any(begin <= day and (end is None or day < end) for begin, end in intervals):
                    continue
                aggregates = groups[code]["days"]
                if aggregates[offset] is None:
                    aggregates[offset] = [weight, weighted_change, 1]
                else:
                    aggregate = aggregates[offset]
                    aggregate[0] += weight
                    aggregate[1] += weighted_change
                    aggregate[2] += 1
    return payload
