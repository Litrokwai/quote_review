"""统计每日沪深主板上涨、下跌和平盘家数。"""

import csv
import json
import sys
from collections import Counter
from decimal import Decimal
from pathlib import Path
from typing import Dict, List, Tuple

STAGE = Path(__file__).resolve().parent
WORKSPACE = Path(r"C:\Users\wangjl\Documents\投资")
sys.path.insert(0, str(WORKSPACE / "catalog-reference" / "scripts"))

from db_connection import create_catalog_engine, text


def load_quotes(paths: List[Path]) -> Dict[Tuple[str, str], dict]:
    quotes = {}
    for path in paths:
        with path.open(encoding="utf-8-sig", newline="") as stream:
            for row in csv.DictReader(stream):
                key = (row["trade_date"], row["symbol"])
                if key in quotes:
                    raise ValueError(f"重复行情 {key}")
                if row["eligible"] == "1":
                    quotes[key] = row
    return quotes


def historical_prices(first: str, last: str) -> dict:
    first = first.replace("-", "")
    last = last.replace("-", "")
    sql = f"""
SELECT F2400 AS trade_date, F2000 AS code, MKT_CL AS market,
       F2401 AS previous_close, F2405 AS adjusted_close
FROM Howgow.dbo.Quote
WHERE F2400 BETWEEN '{first}' AND '{last}'
  AND VAR_CL = 'A' AND MKT_CL IN ('S', 'Z') AND IS_VLD = 1
"""
    quoted = sql.replace("'", "''")
    engine = create_catalog_engine(login_timeout=5, query_timeout=50)
    with engine.connect() as connection:
        rows = connection.execute(text(f"SELECT * FROM OPENQUERY([HOWGOW_SRV], '{quoted}')"))
        mapping = {}
        for day, code, market, previous, close in rows:
            key = (day.date().isoformat(), f"{code.strip()}.{'SH' if market.strip() == 'S' else 'SZ'}")
            if key in mapping:
                raise ValueError(f"复权行情重复 {key}")
            mapping[key] = (previous, close)
    return mapping


def aggregate(quotes: dict, historical: dict) -> dict:
    counts = {}
    missing = Counter()
    missing_limits = Counter()
    for key, quote in quotes.items():
        day = key[0]
        counts.setdefault(day, {"up": 0, "down": 0, "flat": 0, "limitUp": 0, "limitDown": 0})
        day_counts = counts[day]
        if quote["limit_status"] == "limited":
            raw_close = Decimal(quote["close"])
            day_counts["limitUp"] += raw_close == Decimal(quote["up_limit"])
            day_counts["limitDown"] += raw_close == Decimal(quote["down_limit"])
        else:
            missing_limits[day] += 1
        close_text, previous_text = quote["adj_close"], quote.get("adj_prev_close")
        if previous_text and close_text:
            previous, close = Decimal(previous_text), Decimal(close_text)
        elif close_text and key in historical:
            previous, close = historical[key]
        else:
            previous, close = None, None
        if previous is None or previous <= 0 or close is None or close <= 0:
            missing[day] += 1
            continue
        direction = "up" if close > previous else "down" if close < previous else "flat"
        counts[day][direction] += 1
    for day in missing_limits:
        counts[day].update(limitUp=None, limitDown=None)
    dates = sorted(counts)
    print(f"统计区间 {dates[0]} 至 {dates[-1]}，无法比较昨收的主板股票 {sum(missing.values())} 条")
    if missing:
        print(dict(sorted(missing.items())))
    return {
        "dates": dates,
        "days": counts,
        "missing": dict(sorted(missing.items())),
        "missingLimits": dict(sorted(missing_limits.items())),
    }


def main() -> None:
    paths = [Path(path).resolve() for path in sys.argv[1:]]
    if not paths:
        raise ValueError("请提供完整的逐日主板行情 CSV")
    quotes = load_quotes(paths)
    missing_dates = [
        day for (day, _), quote in quotes.items() if quote["adj_close"] and not quote.get("adj_prev_close")
    ]
    historical = historical_prices(min(missing_dates), max(missing_dates)) if missing_dates else {}
    payload = aggregate(quotes, historical)
    output = STAGE / "market-breadth.json"
    temp = output.with_suffix(".json.partial")
    temp.write_text(json.dumps(payload, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")
    temp.replace(output)
    for day in payload["dates"][-3:]:
        print(day, payload["days"][day])


if __name__ == "__main__":
    main()



