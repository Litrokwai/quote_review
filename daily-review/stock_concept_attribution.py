"""计算盘中触及涨停的个股与所属财联社概念的 60 日收益相关性。"""

import csv
import json
from math import isfinite
from pathlib import Path
from collections import defaultdict
from statistics import StatisticsError, correlation

WINDOW = 60
MIN_PAIRS = 48
MIN_OTHER_MEMBERS = 2
RANKS = 10


def active_on(intervals: set[tuple[str, str | None]], day: str) -> bool:
    return any(start <= day and (end is None or day < end) for start, end in intervals)


def load_daily_returns(quotes_path: Path, trading_days: list[str], *, history: dict | None = None) -> dict[str, dict[str, float]]:
    returns_by_day = {day: {} for day in trading_days}
    with quotes_path.open(encoding="utf-8-sig", newline="") as handle:
        for record in csv.DictReader(handle):
            day = record["trade_date"]
            if day not in returns_by_day:
                continue
            close_text, previous_text = record["adj_close"], record["adj_prev_close"]
            if not close_text or not previous_text:
                continue
            close, previous = float(close_text), float(previous_text)
            if not isfinite(close) or not isfinite(previous) or min(close, previous) <= 0:
                continue
            stock = record["symbol"].split(".", 1)[0]
            if record["eligible"] != "1":
                volume = float(record.get("volume") or 0)
                if history is not None and isfinite(volume) and volume > 0:
                    history.setdefault(stock, {})[day] = close / previous - 1
                continue
            if stock in returns_by_day[day]:
                raise ValueError(f"涨停概念归因 {day} 股份代码重复：{stock}")
            returns_by_day[day][stock] = close / previous - 1
    if missing_days := [day for day, returns in returns_by_day.items() if not returns]:
        raise ValueError(f"涨停概念归因缺少交易日行情：{'、'.join(missing_days)}")
    return returns_by_day


def aggregate_concepts(
    day: str, returns: dict[str, float], weights: dict[str, float],
    intervals_by_stock: dict[str, dict[str, set[tuple[str, str | None]]]],
) -> dict[str, tuple[float, float, int]]:
    weights_by_concept = defaultdict(float)
    weighted_returns_by_concept = defaultdict(float)
    counts_by_concept = defaultdict(int)
    for stock, change in returns.items():
        weight = weights.get(stock)
        if weight is None:
            continue
        for code, intervals in intervals_by_stock.get(stock, {}).items():
            if active_on(intervals, day):
                weights_by_concept[code] += weight
                weighted_returns_by_concept[code] += weight * change
                counts_by_concept[code] += 1
    return {
        code: (weight, weighted_returns_by_concept[code], counts_by_concept[code])
        for code, weight in weights_by_concept.items()
    }


def compare(
    stock: str, code: str, days: list[str], intervals: set[tuple[str, str | None]],
    returns_by_day: dict[str, dict[str, float]], weights_by_day: dict[str, dict[str, float]],
    concepts_by_day: dict[str, dict[str, tuple[float, float, int]]],
    history: dict | None = None,
) -> tuple[float | None, int]:
    stock_series, concept_series = [], []
    for day in days:
        stock_return = returns_by_day[day].get(stock)
        in_pool = stock_return is not None
        if not in_pool and history:
            stock_return = history.get(day)
        aggregate = concepts_by_day[day].get(code)
        if stock_return is None or aggregate is None:
            continue
        total_weight, weighted_return, members = aggregate
        own_weight = weights_by_day[day].get(stock, 0) if in_pool and active_on(intervals, day) else 0
        peer_weight = total_weight - own_weight
        if members - int(own_weight > 0) < MIN_OTHER_MEMBERS or peer_weight <= 0:
            continue
        stock_series.append(stock_return)
        concept_series.append((weighted_return - own_weight * stock_return) / peer_weight)

    paired = len(stock_series)
    if paired < MIN_PAIRS:
        return None, paired
    try:
        coefficient = correlation(stock_series, concept_series)
    except StatisticsError:
        return None, paired
    return coefficient, paired


def build_stock_concept_attribution(stage: Path, review: dict) -> dict:
    inputs_path = stage / "stock-concept-attribution-input.json"
    result = {"window": WINDOW, "minPairs": MIN_PAIRS, "topCount": RANKS, "days": {}, "latest": None}
    if not inputs_path.is_file():
        return result

    inputs = json.loads(inputs_path.read_text(encoding="utf-8"))
    with (stage / "factor-history-calendar.csv").open(encoding="utf-8-sig", newline="") as handle:
        calendar = [row["trade_date"] for row in csv.DictReader(handle)]
    if not calendar or calendar != sorted(set(calendar)):
        raise ValueError("涨停概念归因交易日历必须递增且唯一")
    first = calendar.index(inputs["first"])
    last = calendar.index(inputs["last"])
    if first == 0 or last - first + 1 < WINDOW:
        raise ValueError("涨停概念归因交易日历需覆盖完整窗口及前一交易日")

    days = calendar[first:last + 1]
    previous_days = calendar[first - 1:last]
    caps = inputs["floatCaps"]
    missing_caps = [day for day in previous_days if not caps.get(day)]
    if missing_caps:
        raise ValueError(f"涨停概念归因缺少流通市值交易日：{'、'.join(missing_caps)}")
    weights_by_day = {day: caps[previous] for day, previous in zip(days, previous_days, strict=True)}
    intervals_by_stock = defaultdict(lambda: defaultdict(set))
    names = {}
    for stock, code, name, start, end in inputs["memberships"]:
        if code in names and names[code] != name:
            raise ValueError(f"涨停概念归因同一概念名称冲突：{code}")
        names[code] = name
        intervals_by_stock[stock][code].add((start, end))

    history = {}
    returns_by_day = load_daily_returns(stage / "factor-history-quotes.csv", days, history=history)
    concepts_by_day = {
        day: aggregate_concepts(day, returns_by_day[day], weights_by_day[day], intervals_by_stock)
        for day in days
    }

    events_by_day = defaultdict(dict)
    for event in review["events"]:
        if event["direction"] == "up":
            events_by_day[event["date"]][event["symbol"]] = event

    for position, day in enumerate(days):
        if position + 1 < WINDOW or day not in review["dates"]:
            continue
        window_days = days[position + 1 - WINDOW:position + 1]
        rows = []
        for symbol, event in sorted(events_by_day[day].items()):
            stock = symbol.split(".", 1)[0]
            candidates = {
                code: intervals for code, intervals in intervals_by_stock.get(stock, {}).items()
                if active_on(intervals, day)
            }
            ranked = []
            for code, intervals in candidates.items():
                coefficient, paired = compare(
                    stock, code, window_days, intervals, returns_by_day, weights_by_day, concepts_by_day,
                    history.get(stock),
                )
                if coefficient is not None and coefficient > 0:
                    ranked.append({"code": code, "name": names[code], "correlation": coefficient, "paired": paired})
            ranked.sort(key=lambda item: (-item["correlation"], -item["paired"], item["code"]))
            rows.append({
                "symbol": symbol,
                "name": event["name"],
                "sealed": event["sealed"],
                "firstSealTime": event.get("firstSealTime"),
                "conceptCount": len(candidates),
                "results": ranked[:RANKS],
            })
        result["days"][day] = {"start": window_days[0], "rows": rows}

    result["latest"] = next(reversed(result["days"]), None)
    return result
