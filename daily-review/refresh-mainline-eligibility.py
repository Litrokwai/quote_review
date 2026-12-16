"""按沪深主板实际成交口径补齐概念覆盖率分母。"""

import csv
import json
import sys
from datetime import datetime
from collections import defaultdict
from pathlib import Path

STAGE = Path(__file__).resolve().parent
WORKSPACE = Path(r"C:\Users\wangjl\Documents\投资")
sys.path.insert(0, str(WORKSPACE / "catalog-reference" / "scripts"))

from db_connection import create_catalog_engine, text


def load(path: Path) -> dict:
    return json.loads(path.read_text(encoding="utf-8-sig"))


def daily_scope(path: Path, wanted_dates: list) -> dict:
    wanted = set(wanted_dates)
    days = {day: set() for day in wanted_dates}
    with path.open(encoding="utf-8-sig", newline="") as stream:
        for row in csv.DictReader(stream):
            day = row["trade_date"]
            if day in wanted and row["eligible"] == "1":
                days[day].add(row["symbol"])
    if any(not symbols for symbols in days.values()):
        raise ValueError("某个交易日缺少符合口径的主板行情")
    return days


def active_concepts(first: str, last: str) -> dict:
    lower = datetime.strptime(first, "%Y-%m-%d").strftime("%Y%m%d")
    upper = datetime.strptime(last, "%Y-%m-%d").strftime("%Y%m%d")
    query = f"""
SELECT sc.F2000 AS code, sc.ConceptCode AS concept, sc.StartDate AS starts, sc.EndDate AS ends
FROM Howgow.dbo.StockConcept AS sc
JOIN Howgow.dbo.StockConceptClass AS cc ON cc.ConceptCode = sc.ConceptCode
WHERE sc.IS_VLD = 1 AND cc.IS_VLD = 1 AND cc.ConceptClass = 'C01' AND cc.ConceptLevel = 1
  AND sc.StartDate <= '{upper}' AND (sc.EndDate IS NULL OR sc.EndDate > '{lower}')
"""
    quoted = query.replace("'", "''")
    engine = create_catalog_engine(login_timeout=5, query_timeout=30)
    by_code = defaultdict(list)
    with engine.connect() as connection:
        for code, concept, starts, ends in connection.execute(
            text(f"SELECT * FROM OPENQUERY([HOWGOW_SRV], '{quoted}')")
        ):
            by_code[code.strip()].append(
                (concept.strip(), starts.date().isoformat(), ends.date().isoformat() if ends else None)
            )
    return by_code


def append_date(payload: dict, day: str, members_by_concept: dict) -> None:
    index = len(payload["dates"])
    all_members = payload["members"]
    for concept, symbols in members_by_concept.items():
        existing = all_members.setdefault(concept, [])
        adjacent = {item[0]: item for item in existing if item[2] == index}
        for symbol in sorted(symbols):
            if symbol in adjacent:
                adjacent[symbol][2] = index + 1
            else:
                existing.append([symbol, index, index + 1])
    payload["dates"].append(day)


def main() -> None:
    refresh = Path(sys.argv[1])
    payload = load(STAGE / "mainline-eligible-members.json")
    factor = load(refresh / "limit-factor-data.json")
    attribution = load(refresh / "limit-factor-concepts-cls.json")["membersByDate"]
    if factor["dates"][:len(payload["dates"])] != payload["dates"]:
        raise ValueError("历史分母与因子交易日未对齐")
    extra_dates = factor["dates"][len(payload["dates"]):]
    if not extra_dates:
        raise ValueError("缺少待更新的交易日")
    scope = daily_scope(refresh / "quotes_poc.csv", extra_dates)
    raw = active_concepts(extra_dates[0], extra_dates[-1])
    for day in extra_dates:
        members = defaultdict(set)
        matched = set()
        for symbol in scope[day]:
            active = {concept for concept, starts, ends in raw[symbol.split(".")[0]]
                      if starts <= day and (ends is None or day < ends)}
            if active:
                matched.add(symbol)
            for concept in active:
                members[concept].add(symbol)
        for event in factor["events"]:
            if event["date"] == day and event["sealed"]:
                symbol = event["symbol"]
                for concept in attribution[day][symbol]:
                    if symbol not in members[concept]:
                        raise ValueError(f"封板股票未匹配分母 {day} {symbol} {concept}")
        append_date(payload, day, members)
        print(f"{day} 有成交主板 {len(scope[day])} 家，匹配概念 {len(matched)} 家，概念 {len(members)} 个")
    output = STAGE / "mainline-eligible-members-1211.json"
    temporary = output.with_suffix(".json.partial")
    temporary.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    temporary.replace(output)


if __name__ == "__main__":
    main()
