"""续接财联社概念收益、涨停主线和个股概念相关性的增量数据。"""

from __future__ import annotations

import argparse
import csv
import json
from collections import defaultdict
from datetime import date, timedelta
from decimal import Decimal
from math import isfinite
from pathlib import Path
from tempfile import TemporaryDirectory


STAGE = Path(__file__).resolve().parent
BASELINE = STAGE.parents[1] / "daily-review-refresh-20261211"
INPUT_FILENAME = "latest-concepts-input.json"
ATTRIBUTION_INPUT = "stock-concept-attribution-input.json"


def baseline_paths(baseline: Path) -> dict[str, Path]:
    if baseline == BASELINE:
        return {
            "concepts": STAGE / "concept-stock-daily-returns-1211.json",
            "mainline": STAGE / "mainline-stocks-1211.json",
            "eligible": STAGE / "mainline-eligible-members-1211.json",
            "attribution": baseline / "limit-factor-concepts-cls.json",
            "input": STAGE / ATTRIBUTION_INPUT,
        }
    return {
        "concepts": baseline / "concept-stock-daily-returns.json",
        "mainline": baseline / "mainline-stocks.json",
        "eligible": baseline / "mainline-eligible-members.json",
        "attribution": baseline / "limit-factor-concepts-cls.json",
        "input": baseline / ATTRIBUTION_INPUT,
    }


def load(path: Path) -> dict:
    return json.loads(path.read_text(encoding="utf-8-sig"))


def dump(path: Path, payload: dict) -> None:
    path.write_text(
        json.dumps(payload, ensure_ascii=False, separators=(",", ":"), allow_nan=False),
        encoding="utf-8",
    )


def context(refresh: Path, baseline: dict[str, Path]) -> tuple[list[str], list[str]]:
    previous = load(baseline["mainline"])["dates"]
    with (refresh / "calendar_poc.csv").open(encoding="utf-8-sig", newline="") as stream:
        dates = [date.fromisoformat(row["trade_date"]).isoformat() for row in csv.DictReader(stream)]
    if dates != sorted(set(dates)) or dates[:len(previous)] != previous or len(dates) <= len(previous):
        raise ValueError("待更新交易日历须按日期递增且前缀与基准主线历史一致")
    return dates, dates[len(previous):]


def read_new_mainboard_quotes(refresh: Path, new_days: list[str]) -> tuple[set[str], dict[str, set[str]]]:
    scope = {day: set() for day in new_days}
    triggers = set()
    with (refresh / "quotes_poc.csv").open(encoding="utf-8-sig", newline="") as stream:
        for row in csv.DictReader(stream):
            day, symbol = row["trade_date"], row["symbol"]
            if day in scope and row["eligible"] == "1":
                scope[day].add(symbol)
                if row["limit_status"] == "limited" and Decimal(row["high"]) == Decimal(row["up_limit"]):
                    triggers.add(symbol)
    if any(not symbols for symbols in scope.values()):
        raise ValueError("指定交易日缺少符合复盘口径的主板成交行情")
    return triggers, scope


def read_a_share_returns(connection, reader, day: str) -> dict[str, float | None]:
    day_sql = date.fromisoformat(day).strftime("%Y%m%d")
    query = f"""
SELECT s.F2000 AS code, s.F2002 AS market,
       CASE WHEN f.F2106 > 0 AND q.F2401 > 0 AND q.F2405 > 0
            THEN (CONVERT(float, q.F2405) / CONVERT(float, q.F2401) - 1) * 100 END AS change
FROM Howgow.dbo.Stock s
LEFT JOIN Howgow.dbo.QuoteFact f
  ON f.F2000 = s.F2000 AND f.MKT_CL = s.F2002 AND f.F2100 = '{day_sql}'
 AND f.VAR_CL = 'A' AND f.IS_VLD = 1 AND f.F2106 > 0
LEFT JOIN Howgow.dbo.Quote q
  ON q.F2000 = s.F2000 AND q.MKT_CL = s.F2002 AND q.F2400 = '{day_sql}'
 AND q.VAR_CL = 'A' AND q.IS_VLD = 1
WHERE s.F2001 = 'A' AND s.F2002 IN ('S','Z') AND s.IS_VLD = 1
  AND s.F2009 <= '{day_sql}' AND (s.F2019 IS NULL OR s.F2019 >= '{day_sql}')
""".strip()
    returns = {}
    for row in reader(connection, query).mappings():
        code, market = row["code"].strip(), row["market"].strip()
        symbol = code + (".SH" if market == "S" else ".SZ")
        change = float(row["change"]) if row["change"] is not None else None
        if symbol in returns and returns[symbol] != change:
            raise ValueError(f"{day} {symbol} 复权收益冲突")
        returns[symbol] = change
    if not any(value is not None for value in returns.values()):
        raise ValueError(f"{day} 缺少沪深 A 股复权成交行情")
    return returns


def read_historical_caps(
    connection, reader, first: str, last: str, codes: set[str],
) -> dict[str, dict[str, float]]:
    if not codes:
        return {}
    if any(len(code) != 6 or not code.isascii() or not code.isdecimal() for code in codes):
        raise ValueError("新触板证券代码格式错误")
    code_filter = ",".join(f"'{code}'" for code in sorted(codes))
    lower = date.fromisoformat(first)
    upper = date.fromisoformat(last) + timedelta(days=1)
    query = f"""
SELECT F2000 AS code, QotDate AS trade_date, F2S05 AS float_cap
FROM Howgow.dbo.StockIndHist
WHERE QotDate >= '{lower:%Y%m%d}' AND QotDate < '{upper:%Y%m%d}'
  AND IS_VLD = 1 AND F2S05 > 0 AND F2000 IN ({code_filter})
""".strip()
    caps = defaultdict(dict)
    for row in reader(connection, query).mappings():
        day = row["trade_date"].strftime("%Y-%m-%d")
        code = row["code"].strip()
        value = float(row["float_cap"])
        if not isfinite(value) or value <= 0:
            continue
        if code in caps[day] and caps[day][code] != value:
            raise ValueError(f"{day} {code} 历史流通市值冲突")
        caps[day][code] = value
    return caps


def collect(refresh: Path, dates: list[str], new_days: list[str], baseline: dict[str, Path]) -> None:
    from stock_concept_attribution_mapper import create_catalog_engine, read_float_caps, read_memberships, read_production

    old_stocks = load(baseline["mainline"])["stocks"]
    triggered_symbols, _ = read_new_mainboard_quotes(refresh, new_days)
    new_codes = {symbol.split(".")[0] for symbol in triggered_symbols - old_stocks.keys()}
    previous_day = dates[dates.index(new_days[0]) - 1]
    current_dates = [date.fromisoformat(day) for day in [previous_day, *new_days]]
    concept_dates = load(baseline["concepts"])["dates"]
    first_weight_day = concept_dates[concept_dates.index(dates[0]) - 1]
    last_historical_weight_day = dates[dates.index(new_days[0]) - 2]
    engine = create_catalog_engine(login_timeout=5, query_timeout=90)
    try:
        with engine.connect() as connection:
            returns = {day: read_a_share_returns(connection, read_production, day) for day in new_days}
            all_codes = {symbol.split(".")[0] for by_day in returns.values() for symbol in by_day}
            memberships = read_memberships(connection, current_dates[1], current_dates[-1], all_codes)
            float_caps = read_float_caps(connection, current_dates, all_codes)
            historical_caps = read_historical_caps(
                connection, read_production, first_weight_day, last_historical_weight_day, new_codes,
            )
    finally:
        engine.dispose()
    temporary = refresh / (INPUT_FILENAME + ".partial")
    dump(temporary, {
        "dates": new_days, "returns": returns, "floatCaps": float_caps,
        "memberships": memberships, "historicalCaps": historical_caps,
    })
    temporary.replace(refresh / INPUT_FILENAME)
    print(f"概念增量取数完成 {new_days[0]} 至 {new_days[-1]}，补历史新个股 {len(new_codes)} 只")


def sync_active(intervals: list[list], day: str, codes: set[str]) -> None:
    active = set()
    for entry in intervals:
        concept, starts, ends = entry
        if starts <= day and (ends is None or day < ends):
            if concept in codes:
                active.add(concept)
            else:
                entry[2] = day
    intervals.extend([concept, day, None] for concept in sorted(codes - active))


def stock_history(refresh: Path, symbols: set[str], dates: list[str]) -> dict[str, dict[str, float]]:
    wanted_days = set(dates)
    result = defaultdict(dict)
    with (refresh / "quotes_poc.csv").open(encoding="utf-8-sig", newline="") as stream:
        for row in csv.DictReader(stream):
            symbol, day = row["symbol"], row["trade_date"]
            if symbol not in symbols or day not in wanted_days or not row["adj_close"] or not row["adj_prev_close"]:
                continue
            close, previous = float(row["adj_close"]), float(row["adj_prev_close"])
            if isfinite(close) and isfinite(previous) and min(close, previous) > 0:
                result[symbol][day] = (close / previous - 1) * 100
    return result


def append_eligible_day(payload: dict, day: str, members_by_concept: dict[str, set[str]]) -> None:
    index = len(payload["dates"])
    for concept, symbols in members_by_concept.items():
        intervals = payload["members"].setdefault(concept, [])
        adjacent = {item[0]: item for item in intervals if item[2] == index}
        for symbol in sorted(symbols):
            if symbol in adjacent:
                adjacent[symbol][2] = index + 1
            else:
                intervals.append([symbol, index, index + 1])
    payload["dates"].append(day)


def merge(refresh: Path, dates: list[str], new_days: list[str], baseline: dict[str, Path]) -> None:
    source = load(refresh / INPUT_FILENAME)
    factor = load(refresh / "limit-factor-data.json")
    if source["dates"] != new_days or factor["dates"] != dates:
        raise ValueError("概念增量、因子与成交日期不一致")
    concepts = load(baseline["concepts"])
    mainline = load(baseline["mainline"])
    eligible = load(baseline["eligible"])
    attribution = load(baseline["attribution"])
    prior_input = load(baseline["input"])
    _, scope = read_new_mainboard_quotes(refresh, new_days)
    stock_names = factor["securities"]
    new_symbols = stock_names.keys() - mainline["stocks"].keys()
    old_days = dates[:dates.index(new_days[0])]
    previous_days = [old_days[-1], *new_days[:-1]]
    first_weight_day = concepts["dates"][concepts["dates"].index(old_days[0]) - 1]
    historical_weight_days = [first_weight_day, *old_days[:-1]]
    history = stock_history(refresh, new_symbols, old_days)
    prior_intervals = defaultdict(list)
    historical_names = {}
    for stock, concept, name, starts, ends in prior_input["memberships"]:
        prior_intervals[stock].append([concept, starts, ends])
        historical_names[concept] = name
    for symbol in sorted(new_symbols):
        code = symbol.split(".")[0]
        mainline["stocks"][symbol] = {
            "name": stock_names[symbol]["name"],
            "returns": [history[symbol].get(day) for day in old_days],
            "caps": [source["historicalCaps"].get(day, {}).get(code) for day in historical_weight_days],
            "memberships": [item.copy() for item in prior_intervals[code]],
        }
    membership_by_symbol = defaultdict(list)
    names = attribution["concepts"]
    for code, concept, name, starts, ends in source["memberships"]:
        membership_by_symbol[code].append((concept, starts, ends))
        names.setdefault(concept, name)
        historical_names.setdefault(concept, name)
    weights = mainline["conceptWeights"]
    for code, name in names.items():
        concepts["concepts"].setdefault(code, {"name": name, "returns": [None] * len(concepts["dates"])})
        weights.setdefault(code, [None] * len(old_days))
    for day, previous_day in zip(new_days, previous_days, strict=True):
        prior_day_caps = source["floatCaps"][previous_day]
        returns = source["returns"][day]
        current_codes = {symbol.split(".")[0] for symbol in returns}
        active = {
            code: {concept for concept, starts, ends in membership_by_symbol[code]
                   if starts <= day and (ends is None or day < ends)}
            for code in current_codes
        }
        totals = defaultdict(float)
        weighted = defaultdict(float)
        member_count = 0
        valid_count = 0
        for symbol, change in returns.items():
            code = symbol.split(".")[0]
            theme_codes = active[code]
            member_count += len(theme_codes)
            weight = prior_day_caps.get(code)
            if change is None or weight is None:
                continue
            valid_count += len(theme_codes)
            for concept in sorted(theme_codes):
                totals[concept] += weight
                weighted[concept] += weight * change
        for code, row in concepts["concepts"].items():
            row["returns"].append(weighted[code] / totals[code] if totals.get(code) else None)
            weights[code].append(totals.get(code))
        concepts["dates"].append(day)
        mainline["dates"].append(day)
        for symbol, row in mainline["stocks"].items():
            code = symbol.split(".")[0]
            row["returns"].append(returns.get(symbol))
            row["caps"].append(prior_day_caps.get(code))
            sync_active(row["memberships"], day, active.get(code, set()))
        candidates = {event["symbol"] for event in factor["events"] if event["date"] == day}
        if unknown := candidates - scope[day]:
            raise ValueError(f"{day} 存在无有效成交记录的触板股 {sorted(unknown)}")
        attribution["membersByDate"][day] = {
            symbol: sorted(active.get(symbol.split(".")[0], ())) for symbol in sorted(candidates)
        }
        members_by_concept = defaultdict(set)
        for symbol in scope[day]:
            for concept in active.get(symbol.split(".")[0], ()):
                members_by_concept[concept].add(symbol)
        append_eligible_day(eligible, day, members_by_concept)
        concepts["method"]["lastWeightDate"] = previous_day
        concepts["method"]["latestCoverage"] = {
            "members": member_count, "contributed": valid_count,
            "without_return": member_count - valid_count, "concepts_with_return": len(totals),
        }
        print(f"{day} 概念收益 {len(totals)} 条，主板概念 {len(members_by_concept)} 个，触板归因 {len(candidates)} 只")

        known = prior_intervals.keys() | {symbol.split(".")[0] for symbol in scope[day]}
        for code in known:
            sync_active(prior_intervals[code], day, active.get(code, set()))
    concept_series = [row["returns"] for row in concepts["concepts"].values()]
    concepts["method"]["coverage"] = {
        "concept_days": sum(map(len, concept_series)),
        "concept_days_with_return": sum(value is not None for series in concept_series for value in series),
        "concepts_with_no_return": sum(not any(value is not None for value in series) for series in concept_series),
    }
    prior_input["last"] = new_days[-1]
    caps = prior_input["floatCaps"]
    for day, values in source["floatCaps"].items():
        caps.setdefault(day, {}).update({code: value for code, value in values.items() if code not in caps.get(day, {})})
    prior_input["memberships"] = [
        [code, concept, historical_names[concept], starts, ends]
        for code, intervals in sorted(prior_intervals.items())
        for concept, starts, ends in intervals
    ]
    outputs = {
        "concept-stock-daily-returns.json": concepts,
        "mainline-stocks.json": mainline,
        "mainline-eligible-members.json": eligible,
        "limit-factor-concepts-cls.json": attribution,
        ATTRIBUTION_INPUT: prior_input,
    }
    with TemporaryDirectory(prefix="latest-concepts-", dir=refresh) as temporary:
        prepared = Path(temporary)
        for filename, payload in outputs.items():
            dump(prepared / filename, payload)
        for filename in outputs:
            (prepared / filename).replace(refresh / filename)


def main() -> None:
    parser = argparse.ArgumentParser(description="按基准快照续接最新财联社概念收益与涨停主线")
    parser.add_argument("--refresh", required=True, type=Path)
    parser.add_argument("--baseline", default=BASELINE, type=Path)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--collect", action="store_true")
    mode.add_argument("--merge", action="store_true")
    args = parser.parse_args()
    refresh = args.refresh.resolve()
    baseline_dir = args.baseline.resolve()
    if refresh == baseline_dir:
        parser.error("请选择新的增量复盘目录")
    baseline = baseline_paths(baseline_dir)
    dates, new_days = context(refresh, baseline)
    if args.collect:
        collect(refresh, dates, new_days, baseline)
    else:
        merge(refresh, dates, new_days, baseline)


if __name__ == "__main__":
    main()
