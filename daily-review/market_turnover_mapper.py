"""汇总沪深两市全部 A 股每日成交股数和成交金额。"""

from __future__ import annotations

import csv
import json
import sys
from datetime import date, timedelta
from pathlib import Path

from sqlalchemy.exc import DBAPIError

STAGE = Path(__file__).resolve().parent
BASE = STAGE.parents[1] / "daily-review-refresh-20261211"
REFRESH = STAGE.parents[1] / "daily-review-refresh-20261214"

sys.path.insert(0, str(BASE))
from extract_poc import create_catalog_engine, read_production  # noqa: E402


def read_dates(path: Path) -> list[date]:
    with path.open(encoding="utf-8-sig", newline="") as handle:
        dates = [date.fromisoformat(row["trade_date"]) for row in csv.DictReader(handle)]
    if not dates or dates != sorted(set(dates)):
        raise ValueError("复盘交易日历为空或未按日期递增")
    return dates


def read_turnover(connection, dates: list[date]) -> dict:
    first = dates[0]
    upper = dates[-1] + timedelta(days=1)
    query = f"""
SELECT CAST(F2100 AS date) AS trade_date,
       SUM(CAST(F2106 AS decimal(28,4))) AS volume,
       SUM(CAST(F2107 AS decimal(28,4))) AS amount,
       COUNT_BIG(*) AS stock_count,
       COUNT_BIG(CASE WHEN F2107 > 0 THEN 1 END) AS valid_amount_count
FROM Howgow.dbo.QuoteFact
WHERE F2100 >= '{first:%Y%m%d}' AND F2100 < '{upper:%Y%m%d}'
  AND VAR_CL = 'A' AND MKT_CL IN ('S', 'Z') AND IS_VLD = 1 AND F2106 > 0
GROUP BY CAST(F2100 AS date)
ORDER BY trade_date
""".strip()
    days = {}
    for row in read_production(connection, query).mappings():
        day = str(row["trade_date"])[:10]
        volume, amount, count = row["volume"], row["amount"], row["stock_count"]
        if (
            day in days or volume is None or volume <= 0 or amount is None or amount <= 0
            or count <= 0 or count != row["valid_amount_count"]
        ):
            raise ValueError(f"{day} 沪深 A 股汇总成交数据不完整")
        days[day] = {"volume": float(volume), "amount": float(amount), "count": count}
    expected = [day.isoformat() for day in dates]
    if set(days) != set(expected):
        missing = sorted(set(expected) - days.keys())
        extra = sorted(days.keys() - set(expected))
        raise ValueError(f"沪深成交数据日期与复盘日历不一致，缺少 {missing}，多出 {extra}")
    return {day: days[day] for day in expected}


def main() -> None:
    refresh = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else REFRESH
    dates = read_dates(refresh / "calendar_poc.csv")
    source = Path(sys.argv[2]).resolve() if len(sys.argv) > 2 else None
    prior = json.loads(source.read_text(encoding="utf-8"))["days"] if source else {}
    pending = [day for day in dates if day.isoformat() not in prior]
    engine = create_catalog_engine(login_timeout=5, query_timeout=90)
    try:
        with engine.connect() as connection:
            addition = read_turnover(connection, pending) if pending else {}
    finally:
        engine.dispose()
    prior.update(addition)
    payload = {
        "source": "Howgow.dbo.QuoteFact",
        "scope": "沪深两市全部有成交 A 股，成交量为股，成交额为元",
        "days": {day.isoformat(): prior[day.isoformat()] for day in dates},
    }
    path = refresh / "market-turnover.json"
    partial = path.with_suffix(".json.partial")
    partial.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":"), allow_nan=False), encoding="utf-8")
    partial.replace(path)
    print(f"沪深成交数据 {dates[0]} 至 {dates[-1]}，共 {len(dates)} 个交易日")


if __name__ == "__main__":
    try:
        main()
    except DBAPIError as error:
        code = error.orig.args[0] if error.orig.args else None
        detail = f" {code}" if isinstance(code, int) else ""
        raise SystemExit(f"SQL Server 读取失败：{type(error).__name__}{detail}") from None
