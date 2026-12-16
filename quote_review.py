"""Review limit-up and limit-down events from historical daily quotes."""
from __future__ import annotations
import re
import csv
import argparse
from pathlib import Path
from datetime import date, timedelta
from tempfile import NamedTemporaryFile
from report import SUMMARY_FIELDS, summarize
from decimal import Decimal, InvalidOperation
from collections.abc import Iterable, Iterator
from engine import DETAIL_FIELDS, Quote, analyze


QUOTE_COLUMNS = {
    "trade_date", "symbol", "board", "status", "open", "high", "low",
    "close", "up_limit", "down_limit",
}
PRICE_FIELDS = ("open", "high", "low", "close")
PATTERN_LABELS = {
    "one_price": "一字板",
    "natural": "自然板",
    "resealed": "开板回封",
    "failed": "炸板",
    "unknown": "待判定",
}
WINDOW_LABELS = {
    "3d2b": "3天2板",
    "4d3b": "4天3板",
    "5d3b": "5天3板",
    "5d4b": "5天4板",
}
SYMBOL = re.compile(r"[0-9]{6}\.(SH|SZ|BJ)")
DETAIL_LABEL_FIELDS = ("方向", "板型", "连板标签", "几天几板标签")


def open_rows(path: Path, required: set[str]) -> Iterator[tuple[int, dict[str, str]]]:
    with path.open(encoding="utf-8-sig", newline="") as input_file:
        reader = csv.DictReader(input_file)
        headers = reader.fieldnames or []
        missing = required - set(headers)
        if missing:
            raise ValueError(f"{path} 缺少列 {', '.join(sorted(missing))}")
        if len(set(headers)) != len(headers):
            raise ValueError(f"{path} 存在重复列名")
        for row in reader:
            if None in row or None in row.values():
                raise ValueError(f"{path} 第 {reader.line_num} 行列数与表头不一致")
            yield reader.line_num, {key: value.strip() for key, value in row.items()}


def parse_date(value: str) -> date:
    if not re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", value):
        raise ValueError(f"日期格式应为 YYYY-MM-DD，收到 {value!r}")
    return date.fromisoformat(value)


def read_calendar(path: Path) -> list[date]:
    calendar = []
    for line, row in open_rows(path, {"trade_date"}):
        try:
            day = parse_date(row["trade_date"])
            if calendar and day <= calendar[-1]:
                raise ValueError("交易日必须按日期递增且唯一")
        except ValueError as exc:
            raise ValueError(f"{path} 第 {line} 行 {exc}") from exc
        calendar.append(day)
    if not calendar:
        raise ValueError(f"{path} 没有交易日")
    return calendar


def decimal_value(row: dict[str, str], column: str) -> Decimal | None:
    value = row.get(column, "")
    if not value:
        return None
    try:
        number = Decimal(value)
    except InvalidOperation as exc:
        raise ValueError(f"{column} 应为正数，收到 {value!r}") from exc
    if not number.is_finite() or number <= 0:
        raise ValueError(f"{column} 应为有限正数，收到 {value!r}")
    return number


def break_count(row: dict[str, str], column: str) -> int | None:
    value = row.get(column, "")
    if not value:
        return None
    if not re.fullmatch(r"[0-9]+", value):
        raise ValueError(f"{column} 应为非负整数，收到 {value!r}")
    return int(value)


def parse_quote(day: date, row: dict[str, str]) -> Quote:
    symbol = row["symbol"].upper()
    if not SYMBOL.fullmatch(symbol):
        raise ValueError(f"证券代码应为 6 位数字加交易所后缀，收到 {symbol!r}")
    board = row["board"].lower()
    status = row["status"].lower()
    if board not in {"main", "chinext", "star", "bse", "other"}:
        raise ValueError(f"未识别的历史板块 {board!r}")
    if status not in {"normal", "st", "*st", "delisting"}:
        raise ValueError(f"未识别的历史风险状态 {status!r}")
    prices = {column: decimal_value(row, column) for column in PRICE_FIELDS}
    opening, high, low, close = (prices[column] for column in PRICE_FIELDS)
    if any(value is None for value in prices.values()):
        if any(value is not None for value in prices.values()):
            raise ValueError("停牌或无行情时，OHLC 应全部留空")
    elif low > min(opening, close) or high < max(opening, close):
        raise ValueError("OHLC 价格范围无效")
    up_limit = decimal_value(row, "up_limit")
    down_limit = decimal_value(row, "down_limit")
    if (up_limit is None) != (down_limit is None) or (up_limit is not None and up_limit <= down_limit):
        raise ValueError("涨跌停价应同时提供且涨停价应高于跌停价")
    if up_limit is not None and close is not None and (high > up_limit or low < down_limit):
        raise ValueError("OHLC 超出涨跌停价，请核对不复权行情和当日限价")
    return Quote(
        trade_date=day,
        symbol=symbol,
        eligible=board == "main" and status == "normal" and symbol.endswith((".SH", ".SZ")),
        **prices,
        up_limit=up_limit,
        down_limit=down_limit,
        up_breaks=break_count(row, "up_breaks"),
        down_breaks=break_count(row, "down_breaks"),
        adjustment_factor=decimal_value(row, "adjustment_factor"),
    )


def read_quotes(
    path: Path, market_days: set[date], complete_through: date | None, traded_days: set[date],
) -> Iterator[Quote]:
    for line, row in open_rows(path, QUOTE_COLUMNS):
        try:
            day = parse_date(row["trade_date"])
            if complete_through is not None and day > complete_through:
                continue
            if day not in market_days:
                raise ValueError(f"{day} 缺少市场交易日日历")
            quote = parse_quote(day, row)
        except ValueError as exc:
            raise ValueError(f"{path} 第 {line} 行 {exc}") from exc
        if quote.close is not None:
            traded_days.add(day)
        yield quote


def three_year_start(end: date) -> date:
    try:
        return end.replace(year=end.year - 3) + timedelta(days=1)
    except ValueError:
        return end.replace(year=end.year - 3, month=3, day=1)


def comparable_period(
    calendar: list[date], traded_days: set[date], history: list[dict],
) -> tuple[date | None, date | None]:
    unknown_dates = {event["trade_date"] for event in history if event["pattern"] == "unknown"}
    classified_dates = {event["trade_date"] for event in history if event["pattern"] != "unknown"}
    best = (0, None, None)
    first = None
    length = 0
    contains_event = False
    for day in calendar:
        if day not in traded_days or day in unknown_dates:
            first = None
            length = 0
            contains_event = False
            continue
        if first is None:
            first = day
        length += 1
        contains_event = contains_event or day in classified_dates
        if contains_event and length >= best[0]:
            best = (length, first, day)
    return best[1:]


def detail_row(event: dict) -> dict:
    row = dict(event)
    for moment in PRICE_FIELDS:
        key = f"next_{moment}_return"
        row[key] = None if row[key] is None else (row[key] * 100).quantize(Decimal("0.0001"))
    height = event["attempt_streak"]
    suffix = "" if event["sealed"] else "尝试失败"
    row.update({
        "window_tags": "|".join(event["window_tags"]),
        "方向": "涨停" if event["direction"] == "up" else "跌停",
        "板型": PATTERN_LABELS[event["pattern"]],
        "连板标签": ("首板" if height == 1 else f"{height}连板") + suffix,
        "几天几板标签": "|".join(WINDOW_LABELS[tag] + suffix for tag in event["window_tags"]),
    })
    return row


def write_csv(path: Path, fields: tuple[str, ...], rows: Iterable[dict]) -> None:
    temporary = None
    try:
        with NamedTemporaryFile(
            mode="w", dir=path.parent, encoding="utf-8-sig", newline="", delete=False,
        ) as output_file:
            temporary = Path(output_file.name)
            writer = csv.DictWriter(output_file, fieldnames=fields)
            writer.writeheader()
            writer.writerows(rows)
        temporary.replace(path)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)


def run(args: argparse.Namespace) -> None:
    calendar = read_calendar(args.calendar)
    calendar_days = set(calendar)
    if args.complete_through is not None and args.complete_through not in calendar_days:
        raise ValueError("--complete-through 应为日历中的交易日")
    traded_days = set()
    events = analyze(
        read_quotes(args.quotes, calendar_days, args.complete_through, traded_days), calendar,
    )
    if not traded_days:
        raise ValueError("行情文件没有可用日线")
    latest = args.complete_through or max(traded_days)
    if latest not in traded_days:
        raise ValueError(f"行情文件在截止日 {latest} 没有有效日线，请核对 --complete-through")
    last_index = calendar.index(latest)
    end = calendar[last_index - 1] if last_index else latest
    start = args.start or max(three_year_start(end), min(traded_days))
    if start > latest:
        raise ValueError("观察起始日期晚于已完成的最后交易日")
    history_days = [day for day in calendar[:last_index] if start <= day <= end]
    history = [event for event in events if start <= event["trade_date"] <= end] if history_days else []
    comparable_start, comparable_end = comparable_period(history_days, traded_days, history)
    summary = summarize(
        history, start=start, end=end, comparable_start=comparable_start, comparable_end=comparable_end,
    ) if history_days else []

    if args.day is not None and (args.day not in calendar_days or args.day > latest):
        raise ValueError("--date 应为行情已完成的市场交易日")
    detail = []
    for event in events:
        day = event["trade_date"]
        selected = day == args.day if args.day is not None else start <= day <= latest
        if selected:
            if day == latest:
                event = dict(event, next_data_status="pending")
            detail.append(event)
    detail.sort(key=lambda event: (event["trade_date"], event["direction"], event["symbol"]))
    detail_name = f"daily_review_{args.day}.csv" if args.day is not None else "daily_review.csv"

    args.out_dir.mkdir(parents=True, exist_ok=True)
    write_csv(args.out_dir / "historical_summary.csv", SUMMARY_FIELDS, summary)
    write_csv(args.out_dir / detail_name, DETAIL_FIELDS + DETAIL_LABEL_FIELDS, map(detail_row, detail))
    print(f"日线完成至 {latest}，历史汇总 {len(summary)} 行，复盘明细 {len(detail)} 条")
    if comparable_start is not None:
        print(f"四种板型的共同区间 {comparable_start} 至 {comparable_end}")
    else:
        print("四种板型暂缺共同区间")


def main() -> None:
    parser = argparse.ArgumentParser(description="统计沪深主板涨跌停及次日表现")
    parser.add_argument("--quotes", type=Path, required=True, help="按证券代码和日期升序的行情 CSV")
    parser.add_argument("--calendar", type=Path, required=True, help="沪深市场交易日 CSV")
    parser.add_argument("--out-dir", type=Path, default=Path("output"), help="报告目录")
    parser.add_argument("--start", type=parse_date, help="观察起始日，默认最近三年")
    parser.add_argument("--date", dest="day", type=parse_date, help="只导出指定日期的复盘明细")
    parser.add_argument("--complete-through", type=parse_date, help="提供最后一个已完整收盘的交易日")
    args = parser.parse_args()
    try:
        run(args)
    except (OSError, ValueError) as exc:
        parser.exit(2, f"错误 {exc}\n")


if __name__ == "__main__":
    main()
