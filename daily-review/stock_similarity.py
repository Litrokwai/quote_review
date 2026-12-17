"""从主板复权日线生成个股相似度的离线行情。"""

import csv
import json
from math import isfinite
from pathlib import Path

from stock_similarity_concepts import build_similarity_concepts


def industry_history(
    dates: list[str], symbols: dict, lookup: dict, industry_input: Path, industry_returns: Path,
) -> dict[str, list[list]]:
    snapshot = json.loads(industry_input.read_text(encoding="utf-8-sig"))
    indices = json.loads(industry_returns.read_text(encoding="utf-8-sig"))
    names = {code: item["name"] for code, item in indices["concepts"].items()}
    first, last = max(snapshot["returns"]), indices["dates"][-1]
    history = {}
    for symbol in symbols:
        intervals = snapshot["memberships"].get(symbol.split(".", 1)[0], [])
        changes = []
        previous = None
        for position, day in enumerate(dates):
            quote = lookup["days"].get(day, {}).get(symbol)
            name = quote[5] if quote else None
            if name is None and first <= day <= last:
                active = {code for code, start, end in intervals if start <= day and (end is None or day < end)}
                if len(active) == 1:
                    name = names.get(next(iter(active)))
            if name != previous:
                changes.append([position, name])
                previous = name
        if changes:
            history[symbol] = changes
    return history


def parse_bar(row: dict[str, str]) -> list[float | int] | None:
    fields = ("adj_open", "adj_high", "adj_low", "adj_close", "volume")
    if any(not row[field] for field in fields):
        return None
    opening, high, low, close, volume = (float(row[field]) for field in fields)
    if not all(isfinite(value) and value > 0 for value in (opening, high, low, close, volume)):
        return None
    if not low <= min(opening, close) <= max(opening, close) <= high:
        return None
    return [opening, high, low, close, int(volume) if volume.is_integer() else volume]


def build_stock_similarity(
    quotes_path: Path, dates: list[str], lookup: dict, *,
    attribution_input: Path, industry_input: Path, industry_returns: Path,
    driver_history: dict | None = None,
) -> tuple[dict, dict]:
    positions = {day: index for index, day in enumerate(dates)}
    if driver_history is None:
        driver_history = {}
    returns_by_stock = {}
    bars_by_stock = {}
    names = {}
    with quotes_path.open(encoding="utf-8-sig", newline="") as handle:
        for row in csv.DictReader(handle):
            position = positions.get(row["trade_date"])
            if position is None:
                continue
            symbol = row["symbol"]
            eligible = row["eligible"] == "1"
            bar = parse_bar(row)
            if bar is not None:
                if symbol not in bars_by_stock:
                    bars_by_stock[symbol] = [None] * len(dates)
                if bars_by_stock[symbol][position] is not None:
                    raise ValueError(f"个股 K 线日期及证券重复：{row['trade_date']} {symbol}")
                bars_by_stock[symbol][position] = bar
            if not row["adj_close"] or not row["adj_prev_close"]:
                continue
            close, previous = float(row["adj_close"]), float(row["adj_prev_close"])
            if close <= 0 or previous <= 0 or not isfinite(close) or not isfinite(previous):
                continue
            change = round((close / previous - 1) * 100, 4)
            if not eligible:
                volume = float(row.get("volume") or 0)
                if isfinite(volume) and volume > 0:
                    driver_history.setdefault(symbol, {})[position] = change
                continue
            if symbol not in returns_by_stock:
                returns_by_stock[symbol] = [None] * len(dates)
            series = returns_by_stock[symbol]
            if series[position] is not None:
                raise ValueError(f"相似度行情日期及证券重复：{row['trade_date']} {symbol}")
            series[position] = change
            if row["name"]:
                names[symbol] = row["name"]

    stocks = {}
    for symbol in sorted(returns_by_stock):
        profile = lookup["stocks"].get(symbol, {})
        stocks[symbol] = [profile.get("name") or names.get(symbol, symbol), profile.get("initials", "")]
    similarity = {
        "dates": dates,
        "stocks": stocks,
        "returns": returns_by_stock,
        "industryHistory": industry_history(dates, stocks, lookup, industry_input, industry_returns),
        "history": {symbol: driver_history[symbol] for symbol in stocks if symbol in driver_history},
        "conceptTags": build_similarity_concepts(attribution_input, dates, returns_by_stock, driver_history),
    }
    return similarity, {"bars": {symbol: bars_by_stock[symbol] for symbol in stocks if symbol in bars_by_stock}}

