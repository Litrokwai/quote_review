"""按有限交易日区间从好股库读取日榜封单额、首次封板时间。"""

from __future__ import annotations

import argparse
import csv
import json
import sys
from datetime import date, datetime, timedelta
from pathlib import Path
from sqlalchemy.exc import DBAPIError

REFRESH = Path(__file__).resolve().parents[2] / "daily-review-refresh-20261211"
BOARD_TABLE = "Howgow.dbo.stock_limit_list_d"
SESSION_BATCH = 20
MAX_SESSIONS = 121

sys.path.insert(0, str(REFRESH))
from extract_poc import create_catalog_engine, read_production  # noqa: E402


def query_seal_orders(connection, days: list[date], *, both_directions: bool = False) -> dict[str, dict]:
    if (
        not days or len(days) > MAX_SESSIONS
        or any(type(day) is not date for day in days)
        or days != sorted(set(days))
        or (days[-1] - days[0]).days > 210
    ):
        raise ValueError("封单日榜读取必须提供不超过 121 个严格递增的交易日")

    orders = {}
    limit_types = "'1', '5'" if both_directions else "'1'"
    for offset in range(0, len(days), SESSION_BATCH):
        batch = days[offset:offset + SESSION_BATCH]
        batch_days = set(batch)
        start = batch[0]
        stop = batch[-1] + timedelta(days=1)
        # 复用项目的 OPENQUERY 读取方式，仅将校验过的日期渲染为 SQL Server 日期字面量。
        query = f"""
SELECT trade_date, stock_code, market_code, limit_type, limit_volume, limit_amount, max_limit_amount,
       CASE limit_type WHEN '1' THEN first_limit_up_time ELSE first_limit_down_time END AS first_seal_time,
       limit_open_count
FROM {BOARD_TABLE}
WHERE trade_date >= '{start:%Y%m%d}' AND trade_date < '{stop:%Y%m%d}'
  AND IS_VLD = 1 AND limit_type IN ({limit_types}) AND market_code IN ('S', 'Z')
""".strip()
        for row in read_production(connection, query).mappings():
            trade_day = row["trade_date"]
            if isinstance(trade_day, datetime):
                trade_day = trade_day.date()
            if trade_day not in batch_days:
                continue
            stock_code = row["stock_code"].strip()
            market = row["market_code"].strip()
            symbol = stock_code + {"S": ".SH", "Z": ".SZ"}[market]
            direction = {"1": "up", "5": "down"}[str(row["limit_type"]).strip()]
            key = f"{trade_day.isoformat()}|{symbol}|{direction}"
            if key in orders:
                raise ValueError(f"封单日榜记录重复：{trade_day.isoformat()} {symbol} {direction}")

            first_seal = row["first_seal_time"]
            orders[key] = {
                "amount": str(row["limit_amount"]) if row["limit_amount"] is not None else None,
                "volume": str(row["limit_volume"]) if row["limit_volume"] is not None else None,
                "maxAmount": str(row["max_limit_amount"]) if row["max_limit_amount"] is not None else None,
                "firstSealTime": (
                    first_seal.strftime("%H:%M:%S")
                    if isinstance(first_seal, datetime) and first_seal.date() == trade_day else None
                ),
                "openCount": row["limit_open_count"],
            }
    return orders


def main() -> None:
    stage = Path(__file__).resolve().parent
    parser = argparse.ArgumentParser(description="读取指定市场交易日的涨跌停日榜")
    parser.add_argument("--calendar", type=Path, default=stage / "factor-history-calendar.csv", help="市场交易日历")
    parser.add_argument("--start", type=date.fromisoformat, help="第一个交易日")
    parser.add_argument("--through", type=date.fromisoformat, help="最后一个交易日")
    parser.add_argument("--output", type=Path, help="日榜 JSON 输出")
    parser.add_argument("--both-directions", action="store_true", help="同时读取涨停及跌停日榜")
    args = parser.parse_args()
    if (args.start or args.through or args.both_directions) and not args.output:
        parser.error("指定日期区间或读取双向日榜时应提供 --output")
    with args.calendar.open(encoding="utf-8-sig", newline="") as handle:
        days = [date.fromisoformat(row["trade_date"]) for row in csv.DictReader(handle)]
    if args.start or args.through:
        if (args.start and args.start not in days) or (args.through and args.through not in days):
            parser.error("指定日期不在交易日历中")
        days = [day for day in days if (args.start is None or day >= args.start)
                and (args.through is None or day <= args.through)]
    else:
        days = days[-100:]
    if not days:
        parser.error("日榜日期区间为空")
    engine = create_catalog_engine(login_timeout=5, query_timeout=90)
    try:
        with engine.connect() as connection:
            orders = query_seal_orders(connection, days, both_directions=args.both_directions)
    finally:
        engine.dispose()

    output = args.output or (stage / "seal-strength-input.json")
    temporary = output.with_suffix(".json.partial")
    temporary.write_text(json.dumps({"orders": orders}, separators=(",", ":")), encoding="utf-8")
    temporary.replace(output)
    print(f"涨跌停日榜 {days[0]} 至 {days[-1]}，落地 {len(orders):,} 条")


if __name__ == "__main__":
    try:
        main()
    except DBAPIError as error:
        code = error.orig.args[0] if error.orig.args else None
        detail = f" {code}" if isinstance(code, int) else ""
        raise SystemExit(f"SQL Server 读取失败：{type(error).__name__}{detail}") from None
