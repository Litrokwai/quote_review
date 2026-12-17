"""为个股相似度结果按交易日匹配最相关的财联社概念。"""

from bisect import bisect_left, bisect_right
from collections import defaultdict
import json
from math import isfinite
from pathlib import Path
from statistics import StatisticsError, correlation

from stock_concept_attribution import MIN_OTHER_MEMBERS, MIN_PAIRS, WINDOW, active_on, aggregate_concepts


def paired_series(
    code: str,
    own_returns: list[float | None],
    own_weights: list[float],
    member_on_day: list[bool],
    day_aggregates: list[dict[str, tuple[float, float, int]]],
) -> tuple[list[int], list[float], list[float]]:
    positions, stock_returns, concept_returns = [], [], []
    for position, aggregate in enumerate(day_aggregates):
        own_return = own_returns[position]
        concept = aggregate.get(code)
        if own_return is None or concept is None:
            continue
        total_weight, weighted_return, members = concept
        own_weight = own_weights[position] if member_on_day[position] else 0
        peer_weight = total_weight - own_weight
        if members - int(own_weight > 0) < MIN_OTHER_MEMBERS or peer_weight <= 0:
            continue
        positions.append(position)
        stock_returns.append(own_return)
        concept_returns.append((weighted_return - own_weight * own_return) / peer_weight)
    return positions, stock_returns, concept_returns


def build_similarity_concepts(
    inputs_path: Path, dates: list[str], returns_by_stock: dict[str, list[float | None]],
    history: dict | None = None,
) -> dict:
    result = {"names": {}, "byDate": {}}
    if not inputs_path.is_file() or not dates:
        return result
    if dates != sorted(set(dates)):
        raise ValueError("个股相似度交易日历必须按日期递增且唯一")
    inputs = json.loads(inputs_path.read_text(encoding="utf-8-sig"))
    first = max(1, bisect_left(dates, inputs["first"]))
    stop = bisect_right(dates, inputs["last"])
    if stop - first < WINDOW:
        return result

    days = dates[first:stop]
    weights = []
    for day in dates[first - 1:stop - 1]:
        caps = inputs["floatCaps"].get(day, {})
        valid = {stock: cap for stock, cap in caps.items() if isfinite(cap) and cap > 0}
        if not valid:
            raise ValueError(f"个股相似度概念标签缺少前一交易日流通市值：{day}")
        weights.append(valid)

    names = result["names"]
    intervals_by_stock = defaultdict(lambda: defaultdict(set))
    for stock, code, name, start, end in inputs["memberships"]:
        if code in names and names[code] != name:
            raise ValueError(f"财联社概念名称冲突：{code}")
        names[code] = name
        intervals_by_stock[stock][code].add((start, end))

    returns_by_day = [{} for _ in days]
    covered_returns = {}
    for symbol, series in returns_by_stock.items():
        if len(series) != len(dates):
            raise ValueError(f"个股收益序列未与交易日历对齐：{symbol}")
        stock = symbol.split(".", 1)[0]
        aligned = []
        extra = (history or {}).get(symbol, {})
        for position, value in enumerate(series[first:stop]):
            if value is None or not isfinite(value):
                aligned.append(extra.get(first + position))
                continue
            if stock in returns_by_day[position]:
                raise ValueError(f"个股相似度收益证券代码重复：{days[position]} {stock}")
            aligned.append(value)
            returns_by_day[position][stock] = value
        covered_returns[symbol] = aligned

    day_aggregates = [
        aggregate_concepts(day, returns, caps, intervals_by_stock)
        for day, returns, caps in zip(days, returns_by_day, weights, strict=True)
    ]
    cutoffs = range(WINDOW - 1, len(days))
    by_date = {days[position]: {} for position in cutoffs}
    for symbol, own_returns in covered_returns.items():
        stock = symbol.split(".", 1)[0]
        if stock not in intervals_by_stock:
            continue
        own_weights = [caps.get(stock, 0) if stock in daily else 0
                       for caps, daily in zip(weights, returns_by_day, strict=True)]
        best = {}
        for code, intervals in intervals_by_stock[stock].items():
            member_on_day = [active_on(intervals, day) for day in days]
            eligible = [
                position for position in cutoffs if member_on_day[position] and own_returns[position] is not None
            ]
            if not eligible:
                continue
            positions, left, right = paired_series(code, own_returns, own_weights, member_on_day, day_aggregates)
            for position in eligible:
                first_pair = bisect_left(positions, position - WINDOW + 1)
                last_pair = bisect_right(positions, position)
                paired = last_pair - first_pair
                if paired < MIN_PAIRS:
                    continue
                try:
                    rho = correlation(left[first_pair:last_pair], right[first_pair:last_pair])
                except StatisticsError:
                    continue
                if rho <= 0:
                    continue
                rank = (-rho, -paired, code)
                if position not in best or rank < best[position]:
                    best[position] = rank
        for position, (_, _, code) in best.items():
            by_date[days[position]][symbol] = code
    result["byDate"] = by_date
    return result
