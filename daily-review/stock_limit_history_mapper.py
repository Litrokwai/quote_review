"""抽取早期涨跌停触板行情，为近一年样本补齐历史。"""

from __future__ import annotations

import csv
import sys
from datetime import date, datetime
from decimal import Decimal
from pathlib import Path
from tempfile import TemporaryDirectory

from sqlalchemy.exc import DBAPIError

STAGING = Path(__file__).resolve().parent
SOURCE = STAGING.parents[1] / "daily-review-refresh-20261211"
RECENT = STAGING.parents[1] / "daily-review-refresh-20261215"
FIRST_DAY = date(2025, 11, 1)
BATCH_SESSIONS = 20
CALENDAR_FILE = "stock-limit-history-calendar.csv"
QUOTES_FILE = "stock-limit-history-quotes.csv"
QUOTE_FIELDS = (
    "trade_date", "symbol", "eligible", "close", "high", "low", "up_limit", "down_limit",
    "adj_close", "adj_prev_close", "limit_status",
)

sys.path.insert(0, str(SOURCE))
import extract_poc  # noqa: E402


def recent_first_day() -> date:
    with (RECENT / "factor-history-calendar.csv").open(encoding="utf-8-sig", newline="") as file:
        days = [date.fromisoformat(row["trade_date"]) for row in csv.DictReader(file)]
    if not days or days != sorted(set(days)) or days[0] <= FIRST_DAY:
        raise ValueError("近期行情交易日历为空、日期不唯一或缺少历史补齐区间")
    return days[0]


def read_calendar(connection, through_exclusive: date) -> list[date]:
    query = f"""
SELECT PUB_DT
FROM Howgow.dbo.TradeCalendar
WHERE PUB_DT >= '{FIRST_DAY:%Y%m%d}' AND PUB_DT < '{through_exclusive:%Y%m%d}'
  AND IS_VLD = 1 AND F2010 = 1
ORDER BY PUB_DT
""".strip()
    dates = [
        value.date() if isinstance(value, datetime) else value
        for (value,) in extract_poc.read_production(connection, query).all()
    ]
    dates.sort()
    if not dates or len(dates) != len(set(dates)) or not FIRST_DAY <= dates[0] <= dates[-1] < through_exclusive:
        raise ValueError("历史交易日历为空、日期重复或超出取数区间")
    return dates


def load_batch(connection, days: list[date]) -> dict:
    template = (SOURCE / "extract_poc.sql").read_text(encoding="utf-8-sig")
    parameters = {"first_day": days[0].strftime("%Y%m%d"), "last_day": days[-1].strftime("%Y%m%d")}
    sources = {"breaks": []}
    for block in template.split("-- source: ")[1:]:
        name, query = block.split("\n", maxsplit=1)
        if name != "breaks":
            records = extract_poc.read_production(connection, query.strip().format(**parameters)).mappings().all()
            sources[name] = records
            print(f"{name} {len(records):,} 条", flush=True)
    return sources


def append_touches(path: Path, writer: csv.DictWriter) -> int:
    count = 0
    with path.open(encoding="utf-8-sig", newline="") as file:
        for quote in csv.DictReader(file):
            if quote["limit_status"] != "limited" or Decimal(quote.get('volume') or '0') <= 0:
                continue
            up_touch = Decimal(quote["high"]) == Decimal(quote["up_limit"])
            down_touch = Decimal(quote["low"]) == Decimal(quote["down_limit"])
            if up_touch or down_touch:
                writer.writerow(quote)
                count += 1
    return count


def export_quotes(connection, calendar: list[date], scratch: Path, destination: Path) -> int:
    rows = 0
    with destination.open("w", encoding="utf-8-sig", newline="") as file:
        writer = csv.DictWriter(file, fieldnames=QUOTE_FIELDS, extrasaction="ignore")
        writer.writeheader()
        for position in range(0, len(calendar), BATCH_SESSIONS):
            batch = calendar[position:position + BATCH_SESSIONS]
            print(f"读取 {batch[0]} 至 {batch[-1]}（{len(batch)} 个交易日）", flush=True)
            sources = load_batch(connection, batch)
            original_stage = extract_poc.STAGING
            try:
                extract_poc.STAGING = scratch
                extract_poc.extract_quotes(sources, batch)
            finally:
                extract_poc.STAGING = original_stage
            count = append_touches(scratch / "quotes_poc.csv", writer)
            rows += count
            print(f"保留 {count:,} 条涨跌停触板行情", flush=True)
    return rows


def main() -> None:
    last_exclusive = recent_first_day()
    with TemporaryDirectory(prefix="stock-limit-history-", dir=STAGING) as temp:
        scratch = Path(temp)
        calendar_path = scratch / CALENDAR_FILE
        quotes_path = scratch / QUOTES_FILE
        engine = extract_poc.create_catalog_engine(login_timeout=5, query_timeout=90)
        try:
            with engine.connect() as connection:
                calendar = read_calendar(connection, last_exclusive)
                rows = export_quotes(connection, calendar, scratch, quotes_path)
        finally:
            engine.dispose()
        if rows == 0:
            raise ValueError("历史区间缺少涨跌停触板行情")
        with calendar_path.open("w", encoding="utf-8-sig", newline="") as file:
            writer = csv.writer(file)
            writer.writerow(["trade_date"])
            writer.writerows((day.isoformat(),) for day in calendar)
        quotes_path.replace(STAGING / QUOTES_FILE)
        calendar_path.replace(STAGING / CALENDAR_FILE)
    print(f"历史区间 {calendar[0]} 至 {calendar[-1]}，共 {len(calendar)} 日，{rows:,} 条触板行情", flush=True)


if __name__ == "__main__":
    try:
        main()
    except DBAPIError as error:
        code = error.orig.args[0] if error.orig.args else None
        detail = f" {code}" if isinstance(code, int) else ""
        raise SystemExit(f"SQL Server 读取失败：{type(error).__name__}{detail}") from None
