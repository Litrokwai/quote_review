"""导出个股行业与概念走势归因需要的历史成分关系和流通市值。"""

from __future__ import annotations

import csv
import json
import argparse
from collections import Counter
from datetime import date, timedelta
from pathlib import Path

from sqlalchemy.exc import DBAPIError

from stock_concept_attribution_mapper import (
    create_catalog_engine,
    local_date,
    read_float_caps,
    read_memberships,
    read_production,
)

MIN_SESSIONS = 120


def load_scope(snapshot: Path) -> tuple[list[date], set[str]]:
    with (snapshot / "factor-history-calendar.csv").open(encoding="utf-8-sig", newline="") as file:
        calendar = [date.fromisoformat(row["trade_date"]) for row in csv.DictReader(file)]
    if calendar != sorted(set(calendar)) or len(calendar) < MIN_SESSIONS + 1:
        raise ValueError("行业与概念归因需要至少 120 个交易日及前一交易日")
    dates = {day.isoformat() for day in calendar}
    codes = set()
    with (snapshot / "factor-history-quotes.csv").open(encoding="utf-8-sig", newline="") as file:
        for row in csv.DictReader(file):
            if row["trade_date"] not in dates or row["eligible"] != "1":
                continue
            code, market = row["symbol"].split(".")
            if len(code) != 6 or not code.isascii() or not code.isdecimal() or market not in {"SH", "SZ"}:
                raise ValueError(f"股票代码无效 {row['symbol']}")
            codes.add(code)
    if not codes:
        raise ValueError("指定区间没有沪深主板行情")
    return calendar, codes


def read_industries(connection, first: date, last: date, codes: set[str]) -> list[list]:
    upper = last + timedelta(days=1)
    query = f"""
SELECT s.F2000 AS stock, i.F0000 AS industry, i.F0003 AS industry_level,
       CONVERT(varbinary(200), CONVERT(nvarchar(100), i.F0001)) AS name,
       s.AddDate AS starts, s.DelDate AS ends
FROM Howgow.dbo.Industry_v2 AS i
JOIN Howgow.dbo.IndexSample AS s ON s.F8000 = i.F8000 AND s.IS_VLD = 1
WHERE i.IS_VLD = 1 AND i.F0002 = 'INDUS4_CL' AND i.F0003 IN (1, 2, 3)
  AND s.AddDate < '{upper:%Y%m%d}' AND (s.DelDate IS NULL OR s.DelDate > '{first:%Y%m%d}')
""".strip()
    intervals = set()
    for row in read_production(connection, query).mappings():
        stock = row["stock"].strip()
        if stock not in codes or not row["name"] or not row["industry"] or row["starts"] is None:
            continue
        industry = row["industry"].strip()
        name = bytes(row["name"]).decode("utf-16-le").strip()
        if not industry or not name:
            continue
        level = int(row["industry_level"])
        starts = local_date(row["starts"])
        ends = local_date(row["ends"]) if row["ends"] is not None else None
        if starts > last or ends is not None and (ends <= first or ends <= starts):
            continue
        intervals.add((stock, industry, name, level, starts.isoformat(), ends.isoformat() if ends else None))
    if not intervals:
        raise ValueError("指定区间没有有效申万行业成分")
    key = lambda row: (row[0], row[3], row[4], row[1], row[5] or "")
    return [list(row) for row in sorted(intervals, key=key)]


def main() -> None:
    parser = argparse.ArgumentParser(description="读取申万行业、财联社概念历史成分和前一交易日流通市值")
    parser.add_argument("--snapshot", type=Path, required=True, help="现有行情快照目录")
    snapshot = parser.parse_args().snapshot.resolve(strict=True)
    output_path = snapshot / "stock-driver-input.json"
    calendar, codes = load_scope(snapshot)
    first, last = calendar[1], calendar[-1]
    print(f"行情 {first} 至 {last}，{len(calendar) - 1} 日，主板代码 {len(codes):,} 只", flush=True)
    engine = create_catalog_engine(login_timeout=5, query_timeout=90)
    try:
        with engine.connect() as connection:
            industries = read_industries(connection, first, last, codes)
            print(f"申万成分区间 {dict(sorted(Counter(row[3] for row in industries).items()))}", flush=True)
            memberships = read_memberships(connection, first, last, codes)
            print(f"财联社成分区间 {len(memberships):,} 条", flush=True)
            float_caps = read_float_caps(connection, calendar[:-1], codes)
    finally:
        engine.dispose()

    missing = [day.isoformat() for day in calendar[:-1] if not float_caps.get(day.isoformat())]
    if missing:
        raise ValueError(f"归因缺少前一交易日流通市值 {'、'.join(missing)}")
    payload = {
        "first": first.isoformat(),
        "last": last.isoformat(),
        "floatCaps": float_caps,
        "memberships": memberships,
        "industries": industries,
    }
    partial = output_path.with_suffix(".json.partial")
    partial.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":"), allow_nan=False), encoding="utf-8")
    partial.replace(output_path)
    print(f"生成 {output_path.name}，{len(float_caps)} 日流通市值", flush=True)


if __name__ == "__main__":
    try:
        main()
    except DBAPIError as error:
        code = error.orig.args[0] if error.orig.args else None
        detail = f" {code}" if isinstance(code, int) else ""
        raise SystemExit(f"SQL Server 读取失败：{type(error).__name__}{detail}") from None
