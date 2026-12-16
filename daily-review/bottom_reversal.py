"""用收盘涨停事件和复权行情计算底部反转信号及历史表现。"""

import csv
from math import isfinite
from pathlib import Path
from collections import defaultdict


LOOKBACK = 20
BREAKOUT_DAYS = 5
MAX_RANGE_POSITION = 0.35
MIN_DRAWDOWN = 0.12
MIN_VOLUME_MULTIPLE = 1.30
BACKTEST_SESSIONS = 100
QUOTE_FIELDS = ("adj_high", "adj_low", "adj_close", "volume")


def price(row: dict, field: str) -> float:
    try:
        value = float(row[field])
        return value if isfinite(value) else 0.0
    except (KeyError, ValueError, TypeError):
        return 0.0


def reversal(quotes: dict, symbol: str, days: list[str], position: int) -> dict[str, float] | None:
    if position < LOOKBACK:
        return None
    series = [quotes.get((day, symbol)) for day in days[position - LOOKBACK:position + 1]]
    if any(row is None for row in series):
        return None
    high = [price(row, "adj_high") for row in series[:-1]]
    low = [price(row, "adj_low") for row in series[:-1]]
    volume = [price(row, "volume") for row in series[-BREAKOUT_DAYS - 1:]]
    previous_close = price(series[-2], "adj_close")
    current_close = price(series[-1], "adj_close")
    if min(*high, *low, *volume, previous_close, current_close) <= 0 or max(high) <= min(low):
        return None

    range_position = (previous_close - min(low)) / (max(high) - min(low))
    drawdown = 1 - previous_close / max(high)
    breakout = current_close / max(high[-BREAKOUT_DAYS:]) - 1
    volume_multiple = volume[-1] / (sum(volume[:-1]) / BREAKOUT_DAYS)
    return {
        "rangePosition": range_position,
        "drawdown": drawdown,
        "breakout": breakout,
        "volumeMultiple": volume_multiple,
    }


def matches_reversal(measured: dict[str, float]) -> bool:
    return (
        measured["rangePosition"] <= MAX_RANGE_POSITION
        and measured["drawdown"] >= MIN_DRAWDOWN
        and measured["breakout"] > 0
        and measured["volumeMultiple"] >= MIN_VOLUME_MULTIPLE
    )


def load_candidate_quotes(path: Path, symbols: set[str]) -> dict[tuple[str, str], dict[str, str]]:
    with path.open(encoding="utf-8-sig", newline="") as handle:
        return {
            (row["trade_date"], row["symbol"]): {field: row[field] for field in QUOTE_FIELDS}
            for row in csv.DictReader(handle)
            if row["symbol"] in symbols
        }


def build_backtest(quotes_path: Path, factor: dict) -> dict:
    days = factor["dates"]
    history = days[LOOKBACK:][-BACKTEST_SESSIONS:]
    positions = {day: index for index, day in enumerate(days)}
    coverage = {day: {"closed": 0, "checked": 0, "matched": 0} for day in history}
    sealed = [event for event in factor["events"] if event["sealed"] and event["date"] in coverage]
    quotes = load_candidate_quotes(quotes_path, {event["symbol"] for event in sealed}) if sealed else {}
    events = []
    for event in sealed:
        day = event["date"]
        counts = coverage[day]
        counts["closed"] += 1
        measured = reversal(quotes, event["symbol"], days, positions[day])
        if measured is not None:
            counts["checked"] += 1
        matched = measured is not None and matches_reversal(measured)
        if matched:
            counts["matched"] += 1
        events.append({"date": day, "matched": matched, "forwardClose": event["forwardClose"]})
    return {
        "dates": days,
        "historyStart": history[0] if history else None,
        "latest": history[-1] if history else None,
        "holdingPeriods": factor["holdingPeriods"],
        "checkedByDate": coverage,
        "events": events,
    }


def build(refresh: Path, review: dict) -> dict:
    with (refresh / "calendar_poc.csv").open(encoding="utf-8-sig", newline="") as handle:
        days = [row["trade_date"] for row in csv.DictReader(handle)]
    positions = {day: index for index, day in enumerate(days)}
    events = defaultdict(list)
    for event in review["events"]:
        if event["direction"] == "up" and event["sealed"]:
            events[event["date"]].append(event)
    symbols = {event["symbol"] for entries in events.values() for event in entries}
    quotes = load_candidate_quotes(refresh / "quotes_poc.csv", symbols)
    results = {}
    for day in review["dates"]:
        reviewed, matches = 0, []
        for event in events[day]:
            measured = reversal(quotes, event["symbol"], days, positions[day]) if day in positions else None
            if measured is None:
                continue
            reviewed += 1
            if matches_reversal(measured):
                matches.append({
                    "symbol": event["symbol"], "name": event["name"], "industry": event.get("industry"),
                    "height": event["height"], "firstSealTime": event.get("firstSealTime"), **measured,
                })
        results[day] = {"closed": len(events[day]), "checked": reviewed, "matches": matches}
    return {"days": results}

