"""从追加的完整日线更新复盘明细和次日表现。"""

from __future__ import annotations

import argparse
import csv
import json
import sys
from collections import Counter
from datetime import date
from pathlib import Path

PROJECT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PROJECT))
from engine import Quote, iter_events  # noqa: E402
from poc_stage.build_poc import PRICE_FIELDS, positive_price, read_count, to_output_percentage  # noqa: E402

RAW_FILE = "daily_review_data.json"
ENRICHED_FILE = "daily_review_market_cap.json"
NEXT_FIELDS = ("nextDate", "nextStatus", "nextTouched", "nextSealed", "nextOpen", "nextHigh", "nextLow", "nextClose")


def read_json(path: Path) -> dict:
    return json.loads(path.read_text(encoding="utf-8-sig"))


def market_calendar(path: Path) -> list[date]:
    with path.open(encoding="utf-8-sig", newline="") as file:
        days = [date.fromisoformat(row["trade_date"]) for row in csv.DictReader(file)]
    if not days or days != sorted(set(days)):
        raise ValueError(f"交易日历必须按日期递增且唯一：{path}")
    return days


def load_quotes(path: Path, calendar: list[date]) -> tuple[list[Quote], dict]:
    calendar_days = {day.isoformat(): day for day in calendar}
    quotes = []
    rows_by_key = {}
    rows_by_day = Counter()
    with path.open(encoding="utf-8-sig", newline="") as file:
        for row in csv.DictReader(file):
            day = calendar_days.get(row["trade_date"])
            if day is None:
                continue
            symbol = row["symbol"].strip().upper()
            key = (day, symbol)
            if key in rows_by_key:
                raise ValueError(f"日线主键重复：{day} {symbol}")
            prices = {column: positive_price(row, column) for column in PRICE_FIELDS}
            has_quote = all(price is not None for price in prices.values())
            upper, lower = positive_price(row, "up_limit"), positive_price(row, "down_limit")
            has_limit = (
                has_quote and lower is not None and upper is not None
                and lower < upper
                and lower <= prices["low"] <= min(prices["open"], prices["close"])
                and max(prices["open"], prices["close"]) <= prices["high"] <= upper
            )
            if has_quote:
                rows_by_day[day] += 1
            else:
                prices = dict.fromkeys(PRICE_FIELDS)
            quotes.append(Quote(
                day, symbol, row["eligible"].strip().lower() in {"1", "true"},
                **prices, up_limit=upper if has_limit else None, down_limit=lower if has_limit else None,
                up_breaks=read_count(row, "up_breaks"), down_breaks=read_count(row, "down_breaks"),
                adjustment_factor=None,
            ))
            rows_by_key[key] = row

    missing_days = set(calendar) - rows_by_day.keys()
    if missing_days:
        raise ValueError(f"缺少完整市场日线：{', '.join(map(str, sorted(missing_days)))}")
    quotes.sort(key=lambda quote: (quote.symbol, quote.trade_date))
    return quotes, rows_by_key


def review_event(event: dict, row: dict, next_row: dict, planned_next_day: date) -> dict:
    realized_next = event["next_trade_date"]
    returns = dict.fromkeys(f"next{field.capitalize()}" for field in PRICE_FIELDS)
    if event["next_data_status"] == "quote":
        base = positive_price(row, "adj_close")
        adjusted = {field: positive_price(next_row, f"adj_{field}") for field in PRICE_FIELDS}
        if base is not None and all(price is not None for price in adjusted.values()):
            for field, price in adjusted.items():
                returns[f"next{field.capitalize()}"] = to_output_percentage(price / base - 1)
    return {
        "date": event["trade_date"].isoformat(), "symbol": event["symbol"], "name": row["name"],
        "direction": event["direction"], "pattern": event["pattern"], "sealed": event["sealed"],
        "height": event["attempt_streak"], "tags": event["window_tags"],
        "nextDate": (realized_next or planned_next_day).isoformat(), "nextStatus": event["next_data_status"],
        "nextTouched": event["next_touched"], "nextSealed": event["next_sealed"], **returns,
    }


def build_snapshots(
    baseline_dir: Path, refresh_dir: Path, next_day: date,
    metadata: dict, orders: dict, lookup_days: dict,
) -> tuple[dict, dict]:
    raw_baseline = read_json(baseline_dir / RAW_FILE)
    enriched_baseline = read_json(baseline_dir / ENRICHED_FILE)
    baseline_calendar = market_calendar(baseline_dir / "calendar_poc.csv")
    calendar = market_calendar(refresh_dir / "calendar_poc.csv")
    if calendar[:len(baseline_calendar)] != baseline_calendar or len(calendar) <= len(baseline_calendar):
        raise ValueError("新日历需在基准交易日历末尾追加完整市场交易日")
    prior_end, latest = baseline_calendar[-1], calendar[-1]
    if raw_baseline["end"] != prior_end.isoformat() or enriched_baseline["end"] != prior_end.isoformat():
        raise ValueError("基准复盘截止日与交易日历不一致")
    if next_day <= latest:
        raise ValueError("预计下一交易日应晚于已完成复盘的最后一日")
    prior_end_iso = prior_end.isoformat()
    appended_start = calendar[len(baseline_calendar)]
    prior_end_events = [record for record in raw_baseline["events"] if record["date"] == prior_end_iso]
    if any(record["nextDate"] != appended_start.isoformat() for record in prior_end_events):
        raise ValueError("基准期末的预计下一交易日与追加日历不一致")

    quotes, rows_by_key = load_quotes(refresh_dir / "quotes_poc.csv", calendar)
    recalculated = {}
    for event in iter_events(quotes, calendar):
        day, symbol = event["trade_date"], event["symbol"]
        if day < prior_end:
            continue
        row = rows_by_key[(day, symbol)]
        next_row = rows_by_key.get((event["next_trade_date"], symbol), {})
        record = review_event(event, row, next_row, next_day)
        recalculated[(record["date"], symbol, record["direction"])] = record

    expected = {(record["date"], record["symbol"], record["direction"]) for record in prior_end_events}
    actual = {key for key in recalculated if key[0] == prior_end_iso}
    if expected != actual:
        raise ValueError(f"基准日涨跌停主键发生变化：{prior_end}（原 {len(expected)}，新 {len(actual)}）")

    raw_new = []
    enriched_new = []
    for key in sorted(recalculated, reverse=True):
        day, symbol, _ = key
        if day <= prior_end_iso:
            continue
        record = recalculated[key]
        raw_new.append(record)
        row = rows_by_key[(date.fromisoformat(day), symbol)]
        joined_key = "|".join(key)
        order = orders.get(joined_key, {})
        extras = metadata.get(joined_key, {})
        profile = lookup_days.get(day, {}).get(symbol)
        market_cap, industry = (profile[4], profile[5]) if profile else (None, None)
        pattern = record["pattern"]
        open_count = extras.get("openCount", order.get("openCount"))
        if pattern == "unknown" and open_count is not None:
            pattern = "natural" if open_count == 0 else "resealed"
        enriched_new.append({
            **record, "pattern": pattern,
            "firstSealTime": extras.get("firstSealTime", order.get("firstSealTime")),
            "marketCap": extras.get("marketCap", market_cap),
            "industry": extras.get("industry", industry),
            **{field: float(row[field]) if row[field] else None for field in ("close", "volume", "amount")},
        })

    snapshots = []
    for baseline, new_events in ((raw_baseline, raw_new), (enriched_baseline, enriched_new)):
        events = list(new_events)
        for record in baseline["events"]:
            if record["date"] == prior_end_iso:
                key = (record["date"], record["symbol"], record["direction"])
                outcome = recalculated[key]
                record = {**record, **{field: outcome[field] for field in NEXT_FIELDS}}
            events.append(record)
        snapshots.append({
            **baseline, "events": events, "end": latest.isoformat(), "nextThrough": latest.isoformat(),
            "sessions": sum(day.isoformat() >= baseline["start"] for day in calendar),
        })
    return snapshots[0], snapshots[1]


def main() -> None:
    parser = argparse.ArgumentParser(description="增量更新已收盘交易日的涨跌停复盘和次日表现")
    parser.add_argument("--baseline", type=Path, required=True, help="原复盘快照目录")
    parser.add_argument("--refresh", type=Path, required=True, help="包含追加日线及日历的新目录")
    parser.add_argument("--next-date", type=date.fromisoformat, required=True, help="最后一日的下一交易日")
    parser.add_argument("--metadata", type=Path, help="复盘元数据 JSON")
    parser.add_argument("--orders", type=Path, help="含首次封板时间和开板次数的日榜 JSON")
    parser.add_argument("--lookup", type=Path, help="同期个股资料 JSON")
    args = parser.parse_args()
    metadata_path = args.metadata or (args.refresh / "review_event_metadata.json")
    metadata = read_json(metadata_path)["events"] if args.metadata or metadata_path.is_file() else {}
    orders = read_json(args.orders)["orders"] if args.orders else {}
    lookup_days = read_json(args.lookup)["days"] if args.lookup else {}
    snapshots = build_snapshots(args.baseline, args.refresh, args.next_date, metadata, orders, lookup_days)

    for filename, snapshot in zip((RAW_FILE, ENRICHED_FILE), snapshots):
        path = args.refresh / filename
        partial = path.with_suffix(".json.partial")
        partial.write_text(json.dumps(snapshot, ensure_ascii=False, separators=(",", ":"), allow_nan=False), encoding="utf-8")
        partial.replace(path)
    latest = snapshots[1]["end"]
    latest_events = [event for event in snapshots[1]["events"] if event["date"] == latest]
    print(f"复盘更新至 {latest}，当日触板 {len(latest_events)} 条，全部事件 {len(snapshots[1]['events'])} 条")


if __name__ == "__main__":
    main()
