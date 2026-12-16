"""计算封板股的申万一级行业相对强度信号。"""

from __future__ import annotations

import csv
import json
from math import ceil, isfinite, prod
from pathlib import Path

LOOKBACK = 20
SIGNAL_SESSIONS = 100
TOP_FRACTION = 0.20
EXCESS_PRECISION = 10


def load_stock_growth(path: Path, days: list[str]) -> tuple[dict, dict]:
    positions = {day: index for index, day in enumerate(days)}
    eligible = {day: set() for day in days}
    series = {}
    observed = set()
    with path.open(encoding="utf-8-sig", newline="") as file:
        for row in csv.DictReader(file):
            day, symbol = row["trade_date"], row["symbol"]
            if day not in positions:
                continue
            index = positions[day]
            if symbol not in series:
                series[symbol] = [None] * len(days)
            if (day, symbol) in observed:
                raise ValueError(f"日行情重复 {day} {symbol}")
            observed.add((day, symbol))
            if row["eligible"] == "1":
                eligible[day].add(symbol)
            if row["adj_close"] and row["adj_prev_close"] and row["volume"]:
                close = float(row["adj_close"])
                previous = float(row["adj_prev_close"])
                volume = float(row["volume"])
                if all(isfinite(value) and value > 0 for value in (close, previous, volume)):
                    series[symbol][index] = close / previous
    return series, eligible


def load_industry_growth(index_path: Path, days: list[str], warmup: dict) -> tuple[dict, dict]:
    source = json.loads(index_path.read_text(encoding="utf-8-sig"))
    positions = {day: index for index, day in enumerate(source["dates"])}
    growth = {}
    names = {}
    for code, industry in source["concepts"].items():
        names[code] = industry["name"]
        rates = [
            industry["returns"][positions[day]] if day in positions else warmup.get(day, {}).get(code)
            for day in days
        ]
        growth[code] = [
            1 + value / 100 if value is not None and isfinite(value) and value > -100 else None
            for value in rates
        ]
    return growth, names


def preceding_return(growth: list[float | None], position: int) -> float | None:
    window = growth[position - LOOKBACK:position]
    if len(window) != LOOKBACK or any(value is None for value in window):
        return None
    return (prod(window) - 1) * 100


def active_industry(intervals: list, day: str) -> str | None:
    active = {code for code, start, end in intervals if start <= day and (end is None or day < end)}
    return next(iter(active)) if len(active) == 1 else None


def rank_day(
    eligible: set[str], sealed: set[str], day_before: str, position: int,
    stock_growth: dict, memberships: dict, industry_returns: dict, names: dict,
) -> dict:
    ranks = []
    for symbol in eligible:
        industry = active_industry(memberships.get(symbol.split(".")[0], ()), day_before)
        industry_return = industry_returns.get(industry)
        if industry_return is None:
            continue
        stock_return = preceding_return(stock_growth[symbol], position)
        if stock_return is None:
            continue
        excess = round(stock_return - industry_return, EXCESS_PRECISION)
        ranks.append((excess, symbol, industry, stock_return, industry_return))

    ranks.sort(key=lambda entry: (-entry[0], entry[1]))
    size = len(ranks)
    checked = sum(symbol in sealed for _, symbol, _, _, _ in ranks)
    limit = ceil(size * TOP_FRACTION)
    cutoff = ranks[limit - 1][0] if limit else None
    signals = {}
    top_count = 0
    previous_excess = None
    rank = 0
    for index, (excess, symbol, industry, stock_return, industry_return) in enumerate(ranks):
        if excess < cutoff:
            break
        top_count += 1
        if excess != previous_excess:
            rank = index
            previous_excess = excess
        if symbol in sealed:
            signals[symbol] = {
                "industryCode": industry,
                "industry": names[industry],
                "stockReturn": stock_return,
                "industryReturn": industry_return,
                "excess": excess,
                "rank": rank + 1,
                "percentile": (size - rank) / size * 100,
            }
    return {
        "eligibleCount": len(eligible),
        "coveredCount": size,
        "checked": checked,
        "topCount": top_count,
        "cutoffExcess": cutoff,
        "signals": signals,
    }


def build_industry_strength_signal(
    stage: Path, factor: dict, *, refresh: Path | None = None,
) -> dict:
    if refresh is None:
        inputs_path = stage / "industry-strength-input.json"
        index_path = stage / "industry-daily-returns-1211.json"
        quotes_path = stage / "factor-history-quotes.csv"
    else:
        suffix = factor["dates"][-1][5:].replace("-", "")
        inputs_path = stage / f"industry-strength-input-{suffix}.json"
        index_path = stage / f"industry-daily-returns-{suffix}.json"
        quotes_path = refresh / "factor-history-quotes.csv"
    days = factor["dates"]
    if days != sorted(set(days)) or len(days) <= LOOKBACK:
        raise ValueError("行业相对强度需要按日期递增且唯一的完整历史交易日")
    source = json.loads(inputs_path.read_text(encoding="utf-8-sig"))
    memberships = source["memberships"]
    stock_growth, eligible = load_stock_growth(quotes_path, days)
    industry_growth, names = load_industry_growth(index_path, days, source["returns"])
    results = {}
    sealed = {}
    for event in factor["events"]:
        if event["sealed"]:
            sealed.setdefault(event["date"], set()).add(event["symbol"])

    start = max(LOOKBACK, len(days) - SIGNAL_SESSIONS)
    for position in range(start, len(days)):
        day = days[position]
        industry_returns = {code: preceding_return(growth, position) for code, growth in industry_growth.items()}
        results[day] = rank_day(
            eligible[day], sealed.get(day, set()), days[position - 1], position,
            stock_growth, memberships, industry_returns, names,
        )

    return {"days": results, "window": LOOKBACK, "topFraction": TOP_FRACTION}
