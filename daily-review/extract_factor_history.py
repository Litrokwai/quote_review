"""补齐涨停因子回测的历史交易日和复权行情。"""

from __future__ import annotations

import csv
import sys
from datetime import date, datetime
from pathlib import Path
from shutil import copyfileobj
from tempfile import TemporaryDirectory
from typing import BinaryIO

from sqlalchemy.exc import DBAPIError

STAGE = Path(__file__).resolve().parent
SOURCE = STAGE.parents[1] / "daily-review-refresh-20261211"
TOTAL_SESSIONS = 121
LOCAL_SESSIONS = 35
SESSION_BATCH = 20
FIRST_LOCAL_DAY = date(2026, 10, 26)
LAST_LOCAL_DAY = date(2026, 12, 11)

sys.path.insert(0, str(SOURCE))
import extract_poc  # noqa: E402


def read_local_calendar() -> list[date]:
    with (SOURCE / "calendar_poc.csv").open(encoding="utf-8-sig", newline="") as file:
        local_days = [date.fromisoformat(row["trade_date"]) for row in csv.DictReader(file)]
    if (
        len(local_days) != LOCAL_SESSIONS
        or sorted(set(local_days)) != local_days
        or local_days[0] != FIRST_LOCAL_DAY
        or local_days[-1] != LAST_LOCAL_DAY
    ):
        raise ValueError("本地行情交易日与 2026-12-11 基准快照不一致")
    return local_days


def read_history_calendar(connection) -> list[date]:
    sessions = TOTAL_SESSIONS - LOCAL_SESSIONS
    query = f"""
SELECT TOP ({sessions}) PUB_DT
FROM Howgow.dbo.TradeCalendar
WHERE PUB_DT < '{FIRST_LOCAL_DAY:%Y%m%d}' AND IS_VLD = 1 AND F2010 = 1
ORDER BY PUB_DT DESC
""".strip()
    dates = [
        value.date() if isinstance(value, datetime) else value
        for (value,) in reversed(extract_poc.read_production(connection, query).all())
    ]
    if len(dates) != sessions or dates != sorted(set(dates)) or dates[-1] >= FIRST_LOCAL_DAY:
        raise ValueError(f"历史交易日数量或顺序不符，应为 {sessions} 个交易日")
    return dates


def append_quote_rows(source: Path, target: BinaryIO, header: bytes) -> None:
    with source.open("rb") as file:
        if file.readline() != header:
            raise ValueError(f"行情字段与基准快照不一致：{source}")
        copyfileobj(file, target)


def export_history(connection, scratch: Path, days: list[date], target: BinaryIO, header: bytes) -> int:
    extracted_rows = 0
    for offset in range(0, len(days), SESSION_BATCH):
        batch = days[offset:offset + SESSION_BATCH]
        print(f"读取 {batch[0]} 至 {batch[-1]}（{len(batch)} 个交易日）", flush=True)
        sources = extract_poc.load_sources(connection, batch)
        original_stage = extract_poc.STAGING
        try:
            extract_poc.STAGING = scratch
            daily_counts, _ = extract_poc.extract_quotes(sources, batch)
        finally:
            extract_poc.STAGING = original_stage
        append_quote_rows(scratch / "quotes_poc.csv", target, header)
        count = sum(day["rows"] for day in daily_counts.values())
        extracted_rows += count
        print(f"该批写入 {count:,} 行主板行情", flush=True)
    return extracted_rows


def main() -> None:
    local_days = read_local_calendar()
    local_quotes = SOURCE / "quotes_poc.csv"
    with local_quotes.open("rb") as file:
        header = file.readline()
    if tuple(next(csv.reader([header.decode("utf-8-sig").strip()]))) != extract_poc.COLUMNS:
        raise ValueError("本地快照行情字段与原抽取脚本不一致")

    with TemporaryDirectory(prefix="factor-history-", dir=STAGE) as temporary_dir:
        scratch = Path(temporary_dir)
        calendar_path = scratch / "factor-history-calendar.csv"
        quotes_path = scratch / "factor-history-quotes.csv"
        engine = extract_poc.create_catalog_engine(login_timeout=5, query_timeout=90)
        try:
            with engine.connect() as connection, quotes_path.open("wb") as target:
                history_days = read_history_calendar(connection)
                target.write(header)
                rows = export_history(connection, scratch, history_days, target, header)
                append_quote_rows(local_quotes, target, header)
        finally:
            engine.dispose()

        dates = history_days + local_days
        with calendar_path.open("w", encoding="utf-8-sig", newline="") as file:
            writer = csv.writer(file)
            writer.writerow(["trade_date"])
            writer.writerows((day.isoformat(),) for day in dates)
        quotes_path.replace(STAGE / quotes_path.name)
        calendar_path.replace(STAGE / calendar_path.name)

    print(f"行情已补齐 {dates[0]} 至 {dates[-1]}，新增 {rows:,} 行，共 {len(dates)} 个交易日", flush=True)


if __name__ == "__main__":
    try:
        main()
    except DBAPIError as error:
        code = error.orig.args[0] if error.orig.args else None
        detail = f" {code}" if isinstance(code, int) else ""
        raise SystemExit(f"SQL Server 读取失败：{type(error).__name__}{detail}") from None
