"""补齐早期触板事件后第 1、3、5 个交易日的复权收盘价。"""

from __future__ import annotations

import csv
from datetime import date, timedelta
from decimal import Decimal
from pathlib import Path

from sqlalchemy.exc import DBAPIError

from stock_limit_history_mapper import (
    BATCH_SESSIONS, CALENDAR_FILE, QUOTES_FILE, RECENT, STAGING, extract_poc,
)

HORIZONS = (1, 3, 5)
OUTPUT = STAGING / "stock-limit-history-followup.csv"


def read_calendar(path: Path) -> list[str]:
    with path.open(encoding="utf-8-sig", newline="") as file:
        days = [date.fromisoformat(row["trade_date"]).isoformat() for row in csv.DictReader(file)]
    if not days or days != sorted(set(days)):
        raise ValueError(f"交易日历为空、重复或无序 {path.name}")
    return days


def history_targets(
    history: list[str], recent: list[str], event_path: Path,
) -> tuple[dict[str, set[str]], dict[str, dict[str, Decimal]]]:
    if history[-1] >= recent[0]:
        raise ValueError("早期交易日历和近期交易日历有重叠")
    calendar = history + recent
    positions = {day: index for index, day in enumerate(calendar)}
    targets = {}
    cache = {}
    with event_path.open(encoding="utf-8-sig", newline="") as file:
        for row in csv.DictReader(file):
            day, symbol = row["trade_date"], row["symbol"]
            index = positions.get(day)
            code, exchange = symbol.split(".")
            if index is None or index >= len(history):
                raise ValueError(f"早期触板记录不在早期交易日历中 {day} {symbol}")
            if len(code) != 6 or not code.isascii() or not code.isdecimal() or exchange not in {"SH", "SZ"}:
                raise ValueError(f"股票代码格式无效 {symbol}")
            for horizon in HORIZONS:
                after = index + horizon
                if after < len(history):
                    targets.setdefault(calendar[after], set()).add(symbol)
            if row["adj_close"]:
                close = Decimal(row["adj_close"])
                if close.is_finite() and close > 0:
                    values = cache.setdefault(day, {})
                    if symbol in values and values[symbol] != close:
                        raise ValueError(f"触板记录复权收盘价冲突 {day} {symbol}")
                    values[symbol] = close
    found = {
        day: {symbol: cache[day][symbol] for symbol in symbols if symbol in cache.get(day, {})}
        for day, symbols in targets.items()
    }
    return targets, found


def read_batch(connection, needs: dict[str, set[str]]) -> dict[str, dict[str, Decimal]]:
    dates = sorted(needs)
    first, upper = date.fromisoformat(dates[0]), date.fromisoformat(dates[-1]) + timedelta(days=1)
    prefixes = sorted({symbol[:3] for symbols in needs.values() for symbol in symbols})
    code_conditions = " OR ".join(f"q.F2000 LIKE '{prefix}%'" for prefix in prefixes)
    query = f"""
SELECT q.F2400 AS trade_date, q.F2000 AS code, q.MKT_CL AS market, q.F2405 AS adj_close
FROM Howgow.dbo.Quote AS q
JOIN Howgow.dbo.QuoteFact AS f
  ON f.F2100 = q.F2400 AND f.F2000 = q.F2000 AND f.MKT_CL = q.MKT_CL AND f.VAR_CL = q.VAR_CL
WHERE q.F2400 >= '{first:%Y%m%d}' AND q.F2400 < '{upper:%Y%m%d}'
  AND q.VAR_CL = 'A' AND q.MKT_CL IN ('S', 'Z') AND q.IS_VLD = 1 AND f.IS_VLD = 1
  AND ({code_conditions})
  AND f.F2106 > 0 AND f.F2102 > 0 AND f.F2105 > 0 AND f.F2104 > 0
  AND f.F2104 <= f.F2102 AND f.F2104 <= f.F2105 AND f.F2103 >= f.F2102 AND f.F2103 >= f.F2105
  AND q.F2402 > 0 AND q.F2405 > 0 AND q.F2404 > 0
  AND q.F2404 <= q.F2402 AND q.F2404 <= q.F2405 AND q.F2403 >= q.F2402 AND q.F2403 >= q.F2405
""".strip()
    results = {day: {} for day in needs}
    source_days = set()
    markets = {"S": "SH", "Z": "SZ"}
    for row in extract_poc.read_production(connection, query).mappings():
        day = str(row["trade_date"])[:10]
        if day not in needs:
            continue
        source_days.add(day)
        symbol = f"{row['code'].strip()}.{markets[row['market'].strip()]}"
        if symbol not in needs[day]:
            continue
        close = row["adj_close"]
        values = results[day]
        if symbol in values and values[symbol] != close:
            raise ValueError(f"复权收盘价冲突 {day} {symbol}")
        values[symbol] = close
    if missing_days := sorted(set(needs) - source_days):
        raise ValueError(f"复权行情缺少完整日期 {'、'.join(missing_days)}")
    return results


def main() -> None:
    history = read_calendar(STAGING / CALENDAR_FILE)
    recent = read_calendar(RECENT / "factor-history-calendar.csv")
    targets, found = history_targets(history, recent, STAGING / QUOTES_FILE)
    cached_total = sum(map(len, found.values()))
    history_needs = {day: symbols - found[day].keys() for day, symbols in targets.items()}
    engine = extract_poc.create_catalog_engine(login_timeout=5, query_timeout=90)
    try:
        with engine.connect() as connection:
            for position in range(0, len(history), BATCH_SESSIONS):
                batch = {day: history_needs[day] for day in history[position:position + BATCH_SESSIONS]
                         if history_needs.get(day)}
                if not batch:
                    continue
                for day, rows in read_batch(connection, batch).items():
                    found[day].update(rows)
                print(f"复权收盘价 {min(batch)} 至 {max(batch)}，已匹配 {sum(map(len, found.values())):,} 条", flush=True)
    finally:
        engine.dispose()

    count = sum(map(len, found.values()))
    required = sum(map(len, targets.values()))
    if not count:
        raise ValueError("早期触板事件没有匹配到后续复权行情")
    partial = OUTPUT.with_suffix(".csv.partial")
    with partial.open("w", encoding="utf-8-sig", newline="") as file:
        writer = csv.writer(file)
        writer.writerow(("trade_date", "symbol", "adj_close"))
        for day, prices in sorted(found.items()):
            writer.writerows((day, symbol, price) for symbol, price in sorted(prices.items()))
    partial.replace(OUTPUT)
    print(f"匹配 {count:,}/{required:,} 条，复用触板行情 {cached_total:,} 条，未匹配 {required - count:,} 条", flush=True)


if __name__ == "__main__":
    try:
        main()
    except DBAPIError as error:
        code = error.orig.args[0] if error.orig.args else None
        detail = f" {code}" if isinstance(code, int) else ""
        raise SystemExit(f"SQL Server 读取失败：{type(error).__name__}{detail}") from None
