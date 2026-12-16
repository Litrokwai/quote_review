"""导出个股概念归因需要的有效成分关系和前一交易日流通市值。"""

from __future__ import annotations

import csv
import json
import sys
from datetime import date, datetime, timedelta
from math import isfinite
from pathlib import Path

from sqlalchemy.exc import DBAPIError

STAGING = Path(__file__).resolve().parent
REFRESH = STAGING.parents[1] / "daily-review-refresh-20261211"
LOOKBACK_SESSIONS = 60
CAP_BATCH_SESSIONS = 20
OUTPUT = STAGING / "stock-concept-attribution-input.json"

sys.path.insert(0, str(REFRESH))
from extract_poc import create_catalog_engine, read_production  # noqa: E402


def covered_days() -> list[date]:
    with (STAGING / "factor-history-calendar.csv").open(encoding="utf-8-sig", newline="") as file:
        calendar = [date.fromisoformat(row["trade_date"]) for row in csv.DictReader(file)]
    if calendar != sorted(set(calendar)):
        raise ValueError("历史交易日必须按日期递增且唯一")
    lookup = json.loads((STAGING / "stock-lookup-data.json").read_text(encoding="utf-8-sig"))
    review_days = [date.fromisoformat(day) for day in lookup["dates"]]
    if not review_days or review_days != sorted(set(review_days)):
        raise ValueError("复盘交易日为空或未按日期递增")
    positions = {day: index for index, day in enumerate(calendar)}
    if any(day not in positions for day in review_days):
        raise ValueError("历史交易日未覆盖全部复盘日期")
    start = positions[review_days[0]] - LOOKBACK_SESSIONS
    if start < 0:
        raise ValueError(f"缺少首个复盘日前的 {LOOKBACK_SESSIONS} 个交易日")
    return calendar[start:positions[review_days[-1]] + 1]


def quote_codes(days: list[date]) -> set[str]:
    dates = {day.isoformat() for day in days}
    codes = set()
    with (STAGING / "factor-history-quotes.csv").open(encoding="utf-8-sig", newline="") as file:
        for row in csv.DictReader(file):
            if row["trade_date"] not in dates:
                continue
            code, exchange = row["symbol"].split(".")
            if len(code) != 6 or not code.isascii() or not code.isdecimal() or exchange not in {"SH", "SZ"}:
                raise ValueError(f"历史行情股票代码无效 {row['symbol']}")
            codes.add(code)
    if not codes:
        raise ValueError("指定区间缺少沪深主板行情")
    return codes


def local_date(value: date) -> date:
    return value.date() if isinstance(value, datetime) else value


def read_memberships(connection, first: date, last: date, codes: set[str]) -> list[list]:
    upper = last + timedelta(days=1)
    query = f"""
SELECT sc.F2000 AS code, sc.ConceptCode AS concept, sc.StartDate AS starts, sc.EndDate AS ends,
       CONVERT(varbinary(200), CONVERT(nvarchar(100), cc.ConceptName)) AS name
FROM Howgow.dbo.StockConcept sc
JOIN Howgow.dbo.StockConceptClass cc ON cc.ConceptCode = sc.ConceptCode
WHERE sc.IS_VLD = 1 AND cc.IS_VLD = 1 AND cc.ConceptClass = 'C01' AND cc.ConceptLevel = 1
  AND sc.StartDate < '{upper:%Y%m%d}' AND (sc.EndDate IS NULL OR sc.EndDate > '{first:%Y%m%d}')
""".strip()
    names = {}
    intervals = set()
    for row in read_production(connection, query).mappings():
        code = row["code"].strip()
        if code not in codes:
            continue
        concept = row["concept"].strip()
        name = bytes(row["name"]).decode("utf-16-le").strip() if row["name"] else ""
        if not concept or not name:
            continue
        if concept in names and names[concept] != name:
            raise ValueError(f"概念名称不一致 {concept}")
        names[concept] = name
        starts = local_date(row["starts"])
        ends = local_date(row["ends"]) if row["ends"] is not None else None
        if ends is not None and (ends <= first or ends <= starts):
            continue
        intervals.add((code, concept, starts.isoformat(), ends.isoformat() if ends else None))
    if not intervals:
        raise ValueError("指定区间缺少有效财联社概念成分")
    return [
        [code, concept, names[concept], starts, ends]
        for code, concept, starts, ends in sorted(
            intervals, key=lambda entry: (entry[0], entry[1], entry[2], entry[3] or "")
        )
    ]


def read_float_caps(connection, days: list[date], codes: set[str]) -> dict[str, dict[str, float]]:
    prefixes = sorted({code[:3] for code in codes})
    code_filter = " OR ".join(f"F2000 LIKE '{prefix}%'" for prefix in prefixes)
    caps = {day.isoformat(): {} for day in days}
    for index in range(0, len(days), CAP_BATCH_SESSIONS):
        batch = days[index:index + CAP_BATCH_SESSIONS]
        first, last = batch[0], batch[-1]
        upper = last + timedelta(days=1)
        query = f"""
SELECT F2000 AS code, QotDate AS trade_date, F2S05 AS float_cap
FROM Howgow.dbo.StockIndHist
WHERE QotDate >= '{first:%Y%m%d}' AND QotDate < '{upper:%Y%m%d}'
  AND IS_VLD = 1 AND F2S05 > 0 AND ({code_filter})
""".strip()
        written = 0
        for row in read_production(connection, query).mappings():
            code = row["code"].strip()
            day = local_date(row["trade_date"]).isoformat()
            value = float(row["float_cap"])
            if code not in codes or day not in caps or not isfinite(value) or value <= 0:
                continue
            previous = caps[day].get(code)
            if previous is not None and previous != value:
                raise ValueError(f"流通市值冲突 {day} {code}")
            if previous is None:
                caps[day][code] = value
                written += 1
        print(f"流通市值 {first} 至 {last}，{written:,} 条", flush=True)
    for day in days[:-1]:
        if not caps[day.isoformat()]:
            raise ValueError(f"缺少流通市值 {day}")
    return caps


def main() -> None:
    days = covered_days()
    first, last = days[1], days[-1]
    codes = quote_codes(days)
    engine = create_catalog_engine(login_timeout=5, query_timeout=90)
    try:
        with engine.connect() as connection:
            memberships = read_memberships(connection, first, last, codes)
            float_caps = read_float_caps(connection, days, codes)
    finally:
        engine.dispose()
    payload = {
        "first": first.isoformat(),
        "last": last.isoformat(),
        "memberships": memberships,
        "floatCaps": float_caps,
    }
    partial = OUTPUT.with_suffix(".json.partial")
    partial.write_text(
        json.dumps(payload, ensure_ascii=False, separators=(",", ":"), allow_nan=False), encoding="utf-8"
    )
    partial.replace(OUTPUT)
    print(f"归因区间 {first} 至 {last}，成分区间 {len(memberships):,} 条，市值 {len(float_caps)} 日", flush=True)


if __name__ == "__main__":
    try:
        main()
    except DBAPIError as error:
        code = error.orig.args[0] if error.orig.args else None
        detail = f" {code}" if isinstance(code, int) else ""
        raise SystemExit(f"SQL Server 读取失败：{type(error).__name__}{detail}") from None
