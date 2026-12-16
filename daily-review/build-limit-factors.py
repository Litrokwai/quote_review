"""从落地行情生成涨停因子的逐股事件证据。"""

from __future__ import annotations
import csv
import json
import argparse
from pathlib import Path
from datetime import date
from decimal import Decimal
from typing import NamedTuple
from collections import Counter


DEFAULT_INPUT = Path(__file__).resolve().parents[2] / "daily-review-refresh"
DEFAULT_OUTPUT = Path(__file__).with_name("limit-factor-data.json")
HOLDING_PERIODS = (1, 3, 5, 10, 20)
ADJUSTED_FIELDS = {"nextOpen": "adj_open", "nextHigh": "adj_high", "nextClose": "adj_close"}


class DailyQuote(NamedTuple):
    eligible: bool
    name: str
    limit_status: str
    high: Decimal
    close: Decimal
    upper_limit: Decimal | None
    adjusted: dict[str, Decimal | None]


def parse_price(text: str) -> Decimal | None:
    if not text:
        return None
    price = Decimal(text)
    return price if price.is_finite() and price > 0 else None


def load_quotes(path: Path, dates: list[str]) -> dict[tuple[str, str], DailyQuote]:
    calendar = set(dates)
    quotes = {}
    covered = set()
    with path.open(encoding="utf-8-sig", newline="") as file:
        for row in csv.DictReader(file):
            day = row["trade_date"]
            if day not in calendar:
                continue
            symbol = row["symbol"]
            key = (day, symbol)
            if key in quotes:
                raise ValueError(f"{day} {symbol} 日线重复")
            raw_prices = tuple(parse_price(row[column]) for column in ("open", "high", "low", "close"))
            if any(price is None for price in raw_prices):
                continue
            opening, high, low, close = raw_prices
            if low > min(opening, close) or high < max(opening, close):
                raise ValueError(f"{day} {symbol} 开高低收无效")
            upper_limit = parse_price(row["up_limit"])
            limit_status = row["limit_status"]
            if limit_status == "limited" and (upper_limit is None or high > upper_limit):
                raise ValueError(f"{day} {symbol} 涨停价与行情冲突")
            adjusted = {key: parse_price(row[column]) for key, column in ADJUSTED_FIELDS.items()}
            quotes[key] = DailyQuote(
                row["eligible"].strip().lower() in {"1", "true"}, row["name"], limit_status,
                high, close, upper_limit, adjusted,
            )
            covered.add(day)
    if missing := calendar - covered:
        raise ValueError(f"缺少市场日线 {'、'.join(sorted(missing))}")
    return quotes


def following_day_map(dates: list[str], review: dict) -> dict[str, str | None]:
    following = dict(zip(dates, dates[1:]))
    last = dates[-1]
    scheduled = {
        event["nextDate"] for event in review["events"]
        if event["date"] == last and event["nextDate"] and event["nextDate"] > last
    }
    if len(scheduled) > 1:
        raise ValueError("观察期末的下一交易日不一致")
    following[last] = next(iter(scheduled), None)
    return following


def build_payload(
    dates: list[str], review: dict, quotes: dict[tuple[str, str], DailyQuote], *, backtest: bool = False,
) -> dict:
    review_dates = [day for day in dates if review["start"] <= day <= review["end"]]
    if len(review_dates) != review["sessions"] or not review_dates or dates.index(review_dates[0]) < 20:
        raise ValueError("日历需包含完整的复盘日期和首个复盘日前至少 20 个交易日")
    following = following_day_map(dates, review)
    previous = dict(zip(dates[1:], dates))
    events = []
    securities = {}
    date_positions = {day: index for index, day in enumerate(dates)}
    for (day, symbol), quote in sorted(quotes.items()):
        if not quote.eligible or quote.limit_status != "limited" or quote.high != quote.upper_limit:
            continue

        sealed = quote.close == quote.upper_limit
        before_day = previous.get(day)
        before = quotes.get((before_day, symbol))
        first_known = before_day is not None and (
            before is None or not before.eligible or before.limit_status in {"limited", "unlimited"}
        )
        prior_sealed = (
            before is not None and before.eligible
            and before.limit_status == "limited" and before.close == before.upper_limit
        )

        after_day = following[day]
        after = quotes.get((after_day, symbol))
        base = quote.adjusted["nextClose"]
        returns = dict.fromkeys(ADJUSTED_FIELDS)
        if after is not None and base is not None:
            for field, price in after.adjusted.items():
                if price is not None:
                    returns[field] = float(round((price / base - 1) * 100, 4))
        next_sealed = None
        if after is not None and after.limit_status == "limited":
            next_sealed = after.close == after.upper_limit

        item = {
            "date": day, "symbol": symbol, "sealed": sealed, "first": not prior_sealed,
            "nextDate": after_day, **returns, "nextSealed": next_sealed,
        }
        if not first_known:
            item["firstKnown"] = False
        if backtest:
            item["forwardClose"] = holding_returns(dates, date_positions[day], symbol, base, quotes)
        events.append(item)
        if quote.name or symbol not in securities:
            securities[symbol] = {"name": quote.name}

    payload = {"dates": dates, "reviewDates": review_dates, "securities": securities, "events": events}
    if backtest:
        payload["holdingPeriods"] = HOLDING_PERIODS
    return payload


def holding_returns(
    dates: list[str], position: int, symbol: str, base: Decimal | None,
    quotes: dict[tuple[str, str], DailyQuote],
) -> list[float | None]:
    results = []
    for offset in HOLDING_PERIODS:
        end_position = position + offset
        end_quote = quotes.get((dates[end_position], symbol)) if end_position < len(dates) else None
        end_close = end_quote.adjusted["nextClose"] if end_quote is not None else None
        performance = float(round((end_close / base - 1) * 100, 4)) if end_close and base else None
        results.append(performance)
    return results


def main() -> None:
    parser = argparse.ArgumentParser(description="生成涨停因子的交易日、个股与事件数据")
    parser.add_argument("--calendar", type=Path, default=DEFAULT_INPUT / "calendar_poc.csv")
    parser.add_argument("--quotes", type=Path, default=DEFAULT_INPUT / "quotes_poc.csv")
    parser.add_argument("--review", type=Path, default=DEFAULT_INPUT / "daily_review_data.json")
    parser.add_argument("--output", type=Path, default=DEFAULT_OUTPUT)
    parser.add_argument("--backtest", action="store_true", help="附加多持有期复权收益")
    args = parser.parse_args()

    with args.calendar.open(encoding="utf-8-sig", newline="") as file:
        dates = [date.fromisoformat(row["trade_date"]).isoformat() for row in csv.DictReader(file)]
    if not dates or dates != sorted(set(dates)):
        raise ValueError("交易日历需按日期递增且唯一")
    review = json.loads(args.review.read_text(encoding="utf-8-sig"))
    payload = build_payload(dates, review, load_quotes(args.quotes, dates), backtest=args.backtest)
    args.output.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")

    daily_counts = Counter(event["date"] for event in payload["events"])
    print(f"{len(dates)} 个交易日，{len(payload['events'])} 条触板，期末 {daily_counts[dates[-1]]} 条")


if __name__ == "__main__":
    main()
