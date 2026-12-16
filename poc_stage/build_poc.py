"""用限定日期的 SQL Server 行情生成涨跌停复盘小样。"""

from __future__ import annotations
import csv
import sys
import json
import argparse
from pathlib import Path
from datetime import date
from decimal import Decimal
from collections import Counter
from statistics import median


PRICE_FIELDS = ("open", "high", "low", "close")
PATTERNS = {
    "one_price": "一字板", "natural": "自然板", "resealed": "开板回封",
    "failed": "炸板", "unknown": "待判定",
}
DIRECTIONS = {"up": "涨停", "down": "跌停"}
WINDOWS = {"3d2b": "3天2板", "4d3b": "4天3板", "5d3b": "5天3板", "5d4b": "5天4板"}


def read_rows(path: Path) -> list[dict[str, str]]:
    with path.open(encoding="utf-8-sig", newline="") as file:
        return list(csv.DictReader(file))


def positive_price(row: dict[str, str], key: str) -> Decimal | None:
    value = row.get(key)
    if not value:
        return None
    price = Decimal(value)
    return price if price.is_finite() and price > 0 else None


def read_count(row: dict[str, str], key: str) -> int | None:
    value = row.get(key)
    return None if not value else int(value)


def to_output_percentage(value: Decimal | None) -> float | None:
    return None if value is None else float(round(value * 100, 4))


def write_rows(path: Path, fields: list[str], rows: list[dict]) -> None:
    with path.open("w", encoding="utf-8-sig", newline="") as file:
        writer = csv.DictWriter(file, fieldnames=fields)
        writer.writeheader()
        writer.writerows(rows)


def build(args: argparse.Namespace) -> None:
    sys.path.insert(0, str(args.project))
    from engine import Quote, analyze

    calendar = [date.fromisoformat(row["trade_date"][:10]) for row in read_rows(args.calendar)]
    calendar = sorted(day for day in calendar if day <= args.through)
    if len(calendar) < args.sessions + 5 or len(set(calendar)) != len(calendar):
        raise ValueError("日历需覆盖观察期、下一交易日及前置四个交易日，且日期唯一")
    event_days = calendar[-(args.sessions + 1):-1]
    last_day = calendar[-1]
    calendar_days = set(calendar)
    if last_day != args.through:
        raise ValueError("截止日需要是行情已完成的交易日")

    quotes = []
    source_by_key = {}
    excluded_symbols = set()
    source_count_by_day = Counter()
    invalid_limit_by_day = Counter()
    for row in read_rows(args.quotes):
        day = date.fromisoformat(row["trade_date"][:10])
        if day not in calendar_days:
            continue
        symbol = row["symbol"].strip().upper()
        key = (symbol, day)
        if key in source_by_key:
            raise ValueError(f"证券日线重复 {symbol} {day}")
        eligible = row["eligible"].strip().lower() in {"1", "true"}
        prices = {price: positive_price(row, price) for price in PRICE_FIELDS}
        has_quote = all(price is not None for price in prices.values())
        up_limit = positive_price(row, "up_limit")
        down_limit = positive_price(row, "down_limit")
        if has_quote:
            has_valid_limit = (
                up_limit is not None and down_limit is not None
                and down_limit < up_limit
                and down_limit <= prices["low"] <= min(prices["open"], prices["close"])
                and max(prices["open"], prices["close"]) <= prices["high"] <= up_limit
            )
            if not has_valid_limit:
                up_limit = down_limit = None
                if eligible and day < last_day and row.get("limit_status") != "unlimited":
                    excluded_symbols.add(symbol)
                    invalid_limit_by_day[day.isoformat()] += 1
            source_count_by_day[day] += 1
        else:
            prices = dict.fromkeys(PRICE_FIELDS)
        breaks = {direction: read_count(row, f"{direction}_breaks") for direction in DIRECTIONS}
        if any(count is not None and count < 0 for count in breaks.values()):
            raise ValueError(f"开板次数不可为负 {symbol} {day}")
        adjusted = {price: positive_price(row, f"adj_{price}") for price in PRICE_FIELDS}
        source_by_key[key] = (row.get("name", ""), adjusted)
        quotes.append(Quote(day, symbol, eligible, **prices, up_limit=up_limit, down_limit=down_limit,
                            up_breaks=breaks["up"], down_breaks=breaks["down"], adjustment_factor=None))

    missing_dates = calendar_days - source_count_by_day.keys()
    if missing_dates:
        raise ValueError(f"整日行情缺失 {', '.join(str(day) for day in sorted(missing_dates))}")
    quotes = sorted(
        (quote for quote in quotes if quote.symbol not in excluded_symbols),
        key=lambda quote: (quote.symbol, quote.trade_date),
    )
    observations = [
        event for event in analyze(quotes, calendar)
        if event_days[0] <= event["trade_date"] <= event_days[-1]
    ]
    if not observations:
        raise ValueError("选定区间没有可展示的涨跌停事件")
    if any(event["attempt_streak"] >= calendar.index(event["trade_date"]) + 1 for event in observations):
        raise ValueError("存在穿过数据起始日的连板，请增加前置行情")
    observations.sort(key=lambda event: (event["trade_date"], event["symbol"], event["direction"]), reverse=True)

    events = []
    csv_rows = []
    for event in observations:
        symbol = event["symbol"]
        day = event["trade_date"]
        next_day = event["next_trade_date"]
        name, adjusted = source_by_key[(symbol, day)]
        _, next_adjusted = source_by_key.get((symbol, next_day), ("", {}))
        percentages = dict.fromkeys(PRICE_FIELDS)
        if event["next_data_status"] == "quote" and adjusted["close"] is not None:
            if all(next_adjusted.get(price) is not None for price in PRICE_FIELDS):
                percentages = {
                    price: to_output_percentage(next_adjusted[price] / adjusted["close"] - 1)
                    for price in PRICE_FIELDS
                }
        pattern = event["pattern"]
        direction = event["direction"]
        height = event["attempt_streak"]
        item = {
            "date": day.isoformat(), "symbol": symbol, "name": name, "direction": direction,
            "pattern": pattern, "sealed": event["sealed"], "height": height,
            "tags": event["window_tags"], "nextDate": next_day.isoformat(),
            "nextTouched": event["next_touched"], "nextSealed": event["next_sealed"],
            **{f"next{price.capitalize()}": percentage for price, percentage in percentages.items()},
        }
        events.append(item)
        suffix = "" if event["sealed"] else "尝试失败"
        height_label = "首板" if height == 1 else f"{height}连板"
        csv_rows.append({
            "事件日": item["date"], "证券代码": symbol, "证券简称": name,
            "方向": DIRECTIONS[direction], "板型": PATTERNS[pattern], "连板标签": height_label + suffix,
            "几天几板标签": "|".join(WINDOWS[tag] + suffix for tag in item["tags"]),
            "次日": item["nextDate"], "次日开盘涨跌幅(%)": item["nextOpen"],
            "次日最高涨跌幅(%)": item["nextHigh"], "次日最低涨跌幅(%)": item["nextLow"],
            "次日收盘涨跌幅(%)": item["nextClose"], "次日同向触板": item["nextTouched"],
            "次日同向封板": item["nextSealed"],
        })

    payload = {
        "start": event_days[0].isoformat(), "end": event_days[-1].isoformat(),
        "nextThrough": last_day.isoformat(), "sessions": len(event_days), "events": events,
        "excludedSymbols": len(excluded_symbols),
    }
    template = args.template.read_text(encoding="utf-8-sig")
    marker = "__QUOTE_POC_JSON__"
    if template.count(marker) != 1:
        raise ValueError("预览模板应包含一个行情数据占位符")
    payload_json = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).replace("<", r"\u003c")
    args.html.write_text(template.replace(marker, payload_json), encoding="utf-8")
    write_rows(args.output, list(csv_rows[0].keys()), csv_rows)
    summary = {
        "start": payload["start"], "end": payload["end"], "nextThrough": payload["nextThrough"],
        "events": len(events), "excludedSymbols": len(excluded_symbols),
        "invalidLimitByDay": invalid_limit_by_day,
        "counts": {direction: Counter(event["pattern"] for event in events if event["direction"] == direction) for direction in DIRECTIONS},
        "samples": {
            direction: {
                "price_count": len(values),
                "median_close_pct": median(values) if values else None,
            }
            for direction in DIRECTIONS
            for values in [[event["nextClose"] for event in events if event["direction"] == direction and event["nextClose"] is not None]]
        },
    }
    print(json.dumps(summary, ensure_ascii=False))


def main() -> None:
    parser = argparse.ArgumentParser(description="生成沪深主板涨跌停复盘小样")
    for name in ("project", "quotes", "calendar", "template", "html", "output"):
        parser.add_argument(f"--{name}", type=Path, required=True)
    parser.add_argument("--through", type=date.fromisoformat, required=True)
    parser.add_argument("--sessions", type=int, default=10, choices=range(1, 21), metavar="1–20")
    build(parser.parse_args())


if __name__ == "__main__":
    main()
