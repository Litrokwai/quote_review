"""按最新已收盘交易日滚动大盘指数、申万行业指数和行业强度输入。"""

from __future__ import annotations

import argparse
import json
from datetime import date, timedelta
from pathlib import Path
from shutil import copyfile

from sqlalchemy.exc import DBAPIError

from industry_strength_mapper import STAGE, create_catalog_engine, day_of, read_memberships, read_production, read_returns

VISIBLE_SESSIONS = 100
WARMUP_SESSIONS = 20


def read_json(path: Path) -> dict:
    return json.loads(path.read_text(encoding="utf-8-sig"))


def read_sessions(connection, previous: date, through: date) -> list[date]:
    upper = through + timedelta(days=1)
    query = f"""
SELECT PUB_DT
FROM Howgow.dbo.TradeCalendar
WHERE PUB_DT > '{previous:%Y%m%d}' AND PUB_DT < '{upper:%Y%m%d}' AND IS_VLD = 1 AND F2010 = 1
ORDER BY PUB_DT
""".strip()
    sessions = [day_of(row[0]) for row in read_production(connection, query)]
    if sessions != sorted(set(sessions)) or not sessions or sessions[-1] != through:
        raise ValueError(f"交易日历未覆盖 {previous} 后至 {through} 的已选交易日")
    return sessions


def read_market_returns(
    connection, baseline: dict, sessions: list[date], *, allow_missing: bool = False,
) -> dict[str, dict[str, float]]:
    anchor = date.fromisoformat(baseline["dates"][-1])
    last = sessions[-1]
    upper = last + timedelta(days=1)
    benchmarks = baseline["benchmarks"]
    bare_codes = {code.split(".")[0]: code for code in benchmarks}
    aliases = {code: code for code in benchmarks}
    aliases.update(bare_codes)
    if len(bare_codes) != len(benchmarks) or any(
        not item.isascii() or not item.isalnum() for code in benchmarks for item in code.split(".")
    ):
        raise ValueError("大盘指数代码格式无效或市场不唯一")
    query_codes = ", ".join(f"'{code}'" for code in sorted(aliases))
    query = f"""
SELECT F8000 AS code, F8400 AS trade_date, F8401 AS previous_close, F8405 AS closing
FROM Howgow.dbo.IndexQuote
WHERE F8400 >= '{anchor:%Y%m%d}' AND F8400 < '{upper:%Y%m%d}'
  AND F8000 IN ({query_codes}) AND IS_VLD = 1 AND F8401 > 0 AND F8405 > 0
""".strip()
    by_alias = {raw: {} for raw in aliases}
    for row in read_production(connection, query).mappings():
        raw = row["code"].strip()
        if raw not in by_alias:
            continue
        day = day_of(row["trade_date"])
        value = float((row["closing"] / row["previous_close"] - 1) * 100)
        previous = by_alias[raw].get(day)
        if previous is not None and value != previous:
            raise ValueError(f"相同指数代码及日期得到不同收益 {raw} {day}")
        by_alias[raw][day] = value

    result = {day.isoformat(): {} for day in sessions}
    for bare, code in bare_codes.items():
        expected = benchmarks[code]["returns"][-1]
        choices = [by_alias[alias] for alias in (bare, code) if by_alias[alias]]
        if len(choices) > 1 and expected is not None:
            calibrated = [
                values for values in choices if anchor in values and abs(values[anchor] - expected) < 0.00001
            ]
            if calibrated:
                choices = calibrated
        for day in sessions:
            candidates = {values[day] for values in choices if day in values}
            if not candidates:
                if allow_missing:
                    continue
                raise ValueError(f"大盘指数行情缺失 {code} {day}")
            if len(candidates) > 1:
                raise ValueError(f"大盘指数行情存在冲突 {code} {day}")
            result[day.isoformat()][code] = next(iter(candidates))
    completed = {}
    for day, returns in result.items():
        missing = sorted(benchmarks.keys() - returns.keys())
        if missing:
            print(f"{day} 大盘指数缺少 {', '.join(missing)}，使用此前连续可用行情", flush=True)
            break
        completed[day] = returns
    return completed


def roll_returns(baseline: dict, key: str, additions: dict) -> dict:
    old_days = baseline["dates"]
    all_days = old_days + list(additions)
    new_days = all_days[-VISIBLE_SESSIONS:]
    if all_days != sorted(set(all_days)):
        raise ValueError("旧窗口和补充交易日重叠或未按日期排序")
    series = {}
    for code, item in baseline[key].items():
        old_returns = item["returns"]
        if len(old_returns) != len(old_days):
            raise ValueError(f"基准日期和收益数目不一致 {code}")
        returns = old_returns + [daily[code] for daily in additions.values()]
        series[code] = {**item, "returns": returns[-VISIBLE_SESSIONS:]}
    return {**baseline, "dates": new_days, key: series}


def roll_strength_input(baseline: dict, previous_strength: dict, updated: dict) -> dict:
    boundary = updated["dates"][0]
    old_returns = {
        day: {code: item["returns"][index] for code, item in baseline["concepts"].items()}
        for index, day in enumerate(baseline["dates"])
        if day < boundary
    }
    before = {**previous_strength["returns"], **old_returns}
    kept_days = sorted(day for day in before if day < boundary)[-WARMUP_SESSIONS:]
    if len(kept_days) != WARMUP_SESSIONS:
        raise ValueError(f"不足 {WARMUP_SESSIONS} 天行业强度预热行情")
    return {day: before[day] for day in kept_days}


def output_path(directory: Path, stem: str, tag: str) -> Path:
    return directory / f"{stem}-{tag}.json"


def write_snapshot(path: Path, data: dict | Path) -> None:
    partial = path.with_suffix(".json.partial")
    if isinstance(data, Path):
        copyfile(data, partial)
    else:
        partial.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":"), allow_nan=False), encoding="utf-8")
    partial.replace(path)


def main() -> None:
    parser = argparse.ArgumentParser(description="更新大盘指数及申万一级行业指数日收益")
    parser.add_argument("--through", required=True, type=date.fromisoformat, help="已完成行情确认的最后交易日")
    parser.add_argument("--baseline", default="1211", help="上一版日期文件名后缀")
    parser.add_argument("--retain-industry", action="store_true", help="沿用上一版申万行业指数及行业强度输入")
    parser.add_argument("--allow-missing-market", action="store_true", help="仅更新至大盘指数全部齐备的最后交易日")
    args = parser.parse_args()
    tag = args.through.strftime("%m%d")
    if not args.baseline.isascii() or not args.baseline.isdecimal() or len(args.baseline) != 4:
        parser.error("上一版文件后缀应是四位月日")
    if tag == args.baseline:
        parser.error("更新日期必须使用新的文件后缀")

    industry_path = output_path(STAGE, "industry-daily-returns", args.baseline)
    market_path = output_path(STAGE, "market-daily-returns", args.baseline)
    industry = read_json(industry_path)
    market = read_json(market_path)
    strength_path = output_path(STAGE, "industry-strength-input", args.baseline)
    if not strength_path.exists() and args.baseline == "1211":
        strength_path = STAGE / "industry-strength-input.json"
    strength = read_json(strength_path)
    for dates in (industry["dates"], market["dates"]):
        if not dates or dates != sorted(set(dates)):
            raise ValueError("原有指数行情交易日为空或未按日期递增")
    previous_industry = date.fromisoformat(industry["dates"][-1])
    previous_market = date.fromisoformat(market["dates"][-1])
    latest = max(previous_industry, previous_market)
    if args.through <= latest:
        raise ValueError(f"更新日期应晚于现有行情截至日 {latest}")
    previous = previous_market if args.retain_industry else min(previous_industry, previous_market)

    industry_codes = set(industry["concepts"])
    industry_output = industry_path
    strength_output = strength_path
    market_output = market_path
    new_industry = industry
    new_market = market
    engine = create_catalog_engine(login_timeout=5, query_timeout=90)
    try:
        with engine.connect() as connection:
            sessions = read_sessions(connection, previous, args.through)
            market_days = [day for day in sessions if day > previous_market]
            market_additions = read_market_returns(
                connection, market, market_days, allow_missing=args.allow_missing_market
            )
            if market_additions:
                new_market = roll_returns(market, "benchmarks", market_additions)
                market_output = new_market
            if not args.retain_industry:
                industry_days = [day for day in sessions if day > previous_industry]
                new_industry = roll_returns(industry, "concepts", read_returns(connection, industry_days, industry_codes))
                warmup = roll_strength_input(industry, strength, new_industry)
                membership_start = date.fromisoformat(max(warmup))
                memberships = read_memberships(connection, membership_start, args.through, industry_codes)
                industry_output = new_industry
                strength_output = {"memberships": memberships, "returns": warmup}
    finally:
        engine.dispose()

    outputs = (
        ("industry-daily-returns", industry_output),
        ("market-daily-returns", market_output),
        ("industry-strength-input", strength_output),
    )
    for stem, data in outputs:
        write_snapshot(output_path(STAGE, stem, tag), data)
    print(f"大盘指数区间 {new_market['dates'][0]} 至 {new_market['dates'][-1]}")
    print(f"申万一级行业指数区间 {new_industry['dates'][0]} 至 {new_industry['dates'][-1]}")


if __name__ == "__main__":
    try:
        main()
    except DBAPIError as error:
        code = error.orig.args[0] if error.orig.args else None
        detail = f" {code}" if isinstance(code, int) else ""
        raise SystemExit(f"SQL Server 读取失败：{type(error).__name__}{detail}") from None
