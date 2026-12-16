"""Export a bounded recent-session proof-of-concept from read-only SQL Server SELECTs."""

import csv
import json
import sys
from collections import Counter, defaultdict
from datetime import date
from pathlib import Path

from sqlalchemy import text
from sqlalchemy.exc import DBAPIError

STAGING = Path(__file__).resolve().parent
WORKSPACE = Path(r"C:\Users\wangjl\Documents\投资")
sys.path.insert(0, str(WORKSPACE / "catalog-reference" / "scripts"))

from db_connection import create_catalog_engine

LAST_EVENT = date(2026, 12, 4)
LAST_FOLLOW_UP = date(2026, 12, 7)
EVENT_SESSIONS = 10
WARMUP_SESSIONS = 20
RAW_PRICES = ("open", "high", "low", "close")
ADJ_PRICES = ("adj_open", "adj_high", "adj_low", "adj_close")
COLUMNS = (
    "trade_date", "symbol", "name", "eligible", *RAW_PRICES, "up_limit",
    "down_limit", "up_breaks", "down_breaks", *ADJ_PRICES, "volume", "limit_status",
)


def read_production(connection, query):
    quoted = query.replace("'", "''")
    return connection.execute(text(f"SELECT * FROM OPENQUERY([HOWGOW_SRV], '{quoted}')"))


def read_calendar(connection):
    calendar_query = f"""
SELECT TOP ({EVENT_SESSIONS + WARMUP_SESSIONS + 1}) PUB_DT, B1D, F1D
FROM Howgow.dbo.QuoteSpecialDateHist
WHERE PUB_DT <= '{LAST_FOLLOW_UP:%Y%m%d}'
ORDER BY PUB_DT DESC
""".strip()
    calendar = list(reversed(read_production(connection, calendar_query).all()))
    if len(calendar) != EVENT_SESSIONS + WARMUP_SESSIONS + 1:
        raise ValueError("Unexpected calendar length")
    if calendar[-1][0].date() != LAST_FOLLOW_UP or calendar[-2][0].date() != LAST_EVENT:
        raise ValueError("Unexpected tail calendar dates")
    for previous, current in zip(calendar, calendar[1:]):
        if previous[0] != current[1] or previous[2] != current[0]:
            raise ValueError("Calendar rows are not consecutive")
    return [row[0].date() for row in calendar]


def valid_prices(row, selected):
    opening, high, low, closing = (row[column] for column in selected)
    return (
        all(value is not None and value > 0 for value in (opening, high, low, closing))
        and low <= min(opening, closing) <= max(opening, closing) <= high
    )


def quote_key(row):
    return row["market"].strip(), row["code"].strip(), row["trade_date"]


def unique_rows(rows, key, source_name):
    indexed = {}
    for row in rows:
        index = key(row)
        if index in indexed:
            raise ValueError(f"Duplicate {source_name} key {index}")
        indexed[index] = row
    return indexed


def grouped_rows(rows, key):
    indexed = defaultdict(list)
    for row in rows:
        indexed[key(row)].append(row)
    return indexed


def security_key(row):
    return row["market"].strip(), row["code"].strip()


def load_sources(connection, calendar):
    sql = (STAGING / "extract_poc.sql").read_text(encoding="utf-8")
    dates = {"first_day": calendar[0].strftime("%Y%m%d"), "last_day": calendar[-1].strftime("%Y%m%d")}
    sources = {}
    for section in sql.split("-- source: ")[1:]:
        name, query = section.split("\n", maxsplit=1)
        sources[name] = read_production(connection, query.strip().format(**dates)).mappings().all()
        print(name, len(sources[name]), flush=True)
    return sources


def dates_overlap(day, start, stop):
    return start <= day and (stop is None or day < stop)


def join_sources(sources):
    raw = unique_rows(sources["raw"], quote_key, "raw")
    adjusted = unique_rows(sources["adjusted"], quote_key, "adjusted")
    limits = unique_rows(sources["limits"], quote_key, "limits")
    breaks = unique_rows(sources["breaks"], lambda row: (*quote_key(row), str(row["limit_type"]).strip()), "breaks")
    main = grouped_rows(sources["master"], security_key)
    boards = grouped_rows(sources["boards"], lambda row: (row["code"].strip(), row["company"]) if row["code"] else None)
    risk = grouped_rows(sources["risk"], security_key)
    counts = Counter()

    for key in sorted(raw, key=lambda item: (item[1], item[0], item[2])):
        market, code, day = key
        matches = [
            row for row in main.get((market, code), ())
            if row["listed"] <= day and (row["delisted"] is None or day <= row["delisted"])
        ]
        if len(matches) != 1:
            counts["unmatched_or_ambiguous_master_rows"] += 1
            continue
        stock = matches[0]
        history = next(
            (item for item in boards.get((code, stock["company"]), ())
             if dates_overlap(day, item["starts"], item["ends"])),
            None,
        )
        board = history["board"] if history else stock["board"]
        if board != 1:
            counts["other_board_or_missing_board_rows"] += 1
            continue
        in_risk = any(
            dates_overlap(day, state["starts"], state["ends"])
            and (state["cancelled"] is None or day < state["cancelled"])
            for state in risk.get((market, code), ())
        )
        row = dict(raw[key])
        row["symbol"] = code + (".SH" if market == "S" else ".SZ")
        row["name_utf16"] = stock["name_utf16"]
        row["listed_date"] = stock["listed"]
        row["board_source"] = "history" if history else "master"
        row["eligible"] = int(not in_risk)
        for column in ADJ_PRICES:
            row[column] = adjusted.get(key, {}).get(column)
        for column in ("up_limit", "down_limit"):
            row[column] = limits.get(key, {}).get(column)
        row["up_breaks"] = breaks.get((*key, "1"), {}).get("limit_open_count")
        row["down_breaks"] = breaks.get((*key, "5"), {}).get("limit_open_count")
        yield row
    print("excluded scope rows", dict(counts), flush=True)



def extract_quotes(sources, calendar):
    stats = defaultdict(Counter)
    limit_gaps = []
    last_key = None
    valid_days = set(calendar)
    out_path = STAGING / "quotes_poc.csv"
    temp_path = STAGING / "quotes_poc.csv.partial"
    with temp_path.open("w", encoding="utf-8-sig", newline="") as output:
        writer = csv.DictWriter(output, fieldnames=COLUMNS, extrasaction="ignore")
        writer.writeheader()
        for row in join_sources(sources):
            day = row["trade_date"].date()
            key = (row["symbol"], day)
            if day not in valid_days or key == last_key:
                raise ValueError(f"Invalid or duplicate security-session key {key}")
            last_key = key
            summary = stats[day.isoformat()]
            summary["source_rows"] += 1
            if not valid_prices(row, RAW_PRICES):
                summary["invalid_raw_rows_skipped"] += 1
                continue
            row["trade_date"] = day.isoformat()
            row["name"] = bytes(row["name_utf16"]).decode("utf-16-le") if row["name_utf16"] else ""
            summary["rows"] += 1
            summary[f"board_{row['board_source']}"] += 1
            summary["eligible"] += row["eligible"]
            if not valid_prices(row, ADJ_PRICES):
                summary["adjusted_unavailable"] += 1
                row.update(dict.fromkeys(ADJ_PRICES))
            top, bottom = row["up_limit"], row["down_limit"]
            if top is not None and bottom is not None and top > bottom > 0:
                if row["high"] <= top and row["low"] >= bottom:
                    row["limit_status"] = "limited"
                    summary["limited"] += 1
                else:
                    row["limit_status"] = "unknown"
                    summary["limit_conflicts"] += 1
            else:
                row["limit_status"] = "unknown"
                summary["limit_pair_unavailable"] += 1
            if row["eligible"] and row["limit_status"] == "unknown":
                summary["eligible_limit_unknown"] += 1
                limit_gaps.append({
                    "trade_date": row["trade_date"], "symbol": row["symbol"],
                    "listed_date": row["listed_date"].date().isoformat(),
                    "up_limit": None if top is None else str(top),
                    "down_limit": None if bottom is None else str(bottom),
                })
            if row["eligible"] and row["limit_status"] == "limited":
                for direction, extreme, cap in (("up", row["high"], top), ("down", row["low"], bottom)):
                    if extreme == cap:
                        summary[f"{direction}_touch"] += 1
                        if row[f"{direction}_breaks"] is not None:
                            summary[f"{direction}_break_known"] += 1
            writer.writerow(row)
    for day in calendar:
        if not stats[day.isoformat()]["rows"]:
            raise ValueError(f"No mainboard daily records for {day}")
    temp_path.replace(out_path)
    return stats, limit_gaps


def main():
    engine = create_catalog_engine(login_timeout=5, query_timeout=50)
    with engine.connect() as connection:
        calendar = read_calendar(connection)
        sources = load_sources(connection, calendar)
        statistics, limit_gaps = extract_quotes(sources, calendar)
    with (STAGING / "calendar_poc.csv").open("w", encoding="utf-8-sig", newline="") as output:
        writer = csv.writer(output)
        writer.writerow(["trade_date"])
        writer.writerows((day.isoformat(),) for day in calendar)
    metadata = {
        "source": "HOWGOW_SRV linked production catalog, read-only",
        "warmup_first": calendar[0].isoformat(),
        "event_first": calendar[WARMUP_SESSIONS].isoformat(),
        "event_last": LAST_EVENT.isoformat(),
        "next_day_end": LAST_FOLLOW_UP.isoformat(),
        "daily_counts": statistics,
        "eligible_limit_gaps": limit_gaps,
        "notes": [
            "A-share Shanghai and Shenzhen mainboard, valid positive-volume unadjusted daily quotes.",
            "Board from an active StockCodeHist record for the company and code, with Stock.F2016 fallback.",
            "Historical stock status keyed by market, code, share type and effective interval.",
            "Limit type 1 gives up-side breaks and type 5 down-side breaks. Missing source values are blank.",
            "Unknown limits cover incomplete, invalid or conflicting source values. No unsupported unlimited inference.",
            "Name is sourced from Stock short name for display only.",
        ],
    }
    (STAGING / "extract_metadata.json").write_text(
        json.dumps(metadata, indent=2, ensure_ascii=False), encoding="utf-8"
    )
    print(metadata["event_first"], metadata["event_last"], metadata["next_day_end"],
          sum(day["rows"] for day in statistics.values()), len(limit_gaps), flush=True)


if __name__ == "__main__":
    try:
        main()
    except DBAPIError as error:
        detail = error.orig.args[0] if isinstance(error.orig.args[0], int) else "<redacted>"
        raise SystemExit(f"SQL Server error: {type(error).__name__} {detail}") from None
