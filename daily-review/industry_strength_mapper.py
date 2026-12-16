"""读取申万一级行业有效成分和缺少的指数预热收益。"""

from __future__ import annotations

import csv
import json
import sys
from datetime import date, datetime, timedelta
from pathlib import Path

from sqlalchemy.exc import DBAPIError

STAGE = Path(__file__).resolve().parent
REFRESH = STAGE.parents[1] / "daily-review-refresh-20261211"
OUTPUT = STAGE / "industry-strength-input.json"

sys.path.insert(0, str(REFRESH))
from extract_poc import create_catalog_engine, read_production  # noqa: E402


def day_of(value: date) -> date:
    return value.date() if isinstance(value, datetime) else value


def local_coverage() -> tuple[list[date], list[date], set[str]]:
    close_returns = json.loads((STAGE / "industry-daily-returns-1211.json").read_text(encoding="utf-8-sig"))
    index_dates = [date.fromisoformat(value) for value in close_returns["dates"]]
    with (STAGE / "factor-history-calendar.csv").open(encoding="utf-8-sig", newline="") as file:
        days = [date.fromisoformat(row["trade_date"]) for row in csv.DictReader(file)]
    signal_days = days[-100:]
    if days != sorted(set(days)) or days[-100:] != index_dates or len(days) < 120:
        raise ValueError("申万指数区间与历史交易日历不一致")
    first = days.index(signal_days[0])
    return signal_days, days[first - 20:first], set(close_returns["concepts"])


def read_memberships(connection, first: date, last: date, industry_codes: set[str]) -> dict[str, list]:
    upper = last + timedelta(days=1)
    query = f"""
SELECT i.F0000 AS industry, s.F2000 AS code, s.AddDate AS starts, s.DelDate AS ends
FROM Howgow.dbo.Industry_v2 AS i
JOIN Howgow.dbo.IndexSample AS s ON s.F8000 = i.F8000 AND s.IS_VLD = 1
WHERE i.IS_VLD = 1 AND i.F0002 = 'INDUS4_CL' AND i.F0003 = 1
  AND s.AddDate < '{upper:%Y%m%d}' AND (s.DelDate IS NULL OR s.DelDate > '{first:%Y%m%d}')
""".strip()
    members = {}
    for row in read_production(connection, query).mappings():
        code = row["code"].strip()
        industry = row["industry"].strip()
        if len(code) != 6 or not code.isascii() or not code.isdecimal() or industry not in industry_codes:
            continue
        starts = day_of(row["starts"])
        ends = day_of(row["ends"]) if row["ends"] is not None else None
        if ends is not None and (ends <= starts or ends <= first):
            continue
        members.setdefault(code, set()).add((industry, starts.isoformat(), ends.isoformat() if ends else None))
    if not members:
        raise ValueError("在指定交易日期间没有有效申万一级行业成分")
    return {
        code: sorted(intervals, key=lambda entry: (entry[0], entry[1], entry[2] or ""))
        for code, intervals in sorted(members.items())
    }


def read_returns(connection, days: list[date], industry_codes: set[str]) -> dict[str, dict[str, float]]:
    first, last = days[0], days[-1]
    upper = last + timedelta(days=1)
    query = f"""
SELECT i.F0000 AS industry, q.F8400 AS trade_date, q.F8401 AS previous_close, q.F8405 AS closing
FROM Howgow.dbo.IndexQuote AS q
JOIN Howgow.dbo.Industry_v2 AS i ON i.F8000 = q.F8000
WHERE i.IS_VLD = 1 AND i.F0002 = 'INDUS4_CL' AND i.F0003 = 1 AND q.IS_VLD = 1
  AND q.F8400 >= '{first:%Y%m%d}' AND q.F8400 < '{upper:%Y%m%d}'
  AND q.F8401 > 0 AND q.F8405 > 0
""".strip()
    returns = {day.isoformat(): {} for day in days}
    for row in read_production(connection, query).mappings():
        day = day_of(row["trade_date"]).isoformat()
        industry = row["industry"].strip()
        if day not in returns or industry not in industry_codes:
            continue
        value = float((row["closing"] / row["previous_close"] - 1) * 100)
        old = returns[day].get(industry)
        if old is not None and old != value:
            raise ValueError(f"行业收益冲突 {day} {industry}")
        returns[day][industry] = value
    gaps = [(day, len(industry_codes - set(values))) for day, values in returns.items() if set(values) != industry_codes]
    if gaps:
        raise ValueError(f"行业预热行情缺少 {gaps}")
    return returns


def main() -> None:
    signal_days, warmup_days, industry_codes = local_coverage()
    engine = create_catalog_engine(login_timeout=5, query_timeout=90)
    try:
        with engine.connect() as connection:
            memberships = read_memberships(connection, warmup_days[-1], signal_days[-1], industry_codes)
            returns = read_returns(connection, warmup_days, industry_codes)
    finally:
        engine.dispose()
    payload = {"memberships": memberships, "returns": returns}
    partial = OUTPUT.with_suffix(".json.partial")
    partial.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":"), allow_nan=False), encoding="utf-8")
    partial.replace(OUTPUT)
    print(f"行业成分 {len(memberships):,} 只，指数预热 {len(returns)} 日 × {len(industry_codes)} 个行业")


if __name__ == "__main__":
    try:
        main()
    except DBAPIError as error:
        code = error.orig.args[0] if error.orig.args else None
        detail = f" {code}" if isinstance(code, int) else ""
        raise SystemExit(f"SQL Server 读取失败：{type(error).__name__}{detail}") from None
