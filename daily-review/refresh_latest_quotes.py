from __future__ import annotations

import csv
import sys
import argparse
from datetime import date
from pathlib import Path
from tempfile import TemporaryDirectory
from shutil import copyfileobj

STAGE = Path(__file__).resolve().parent
ROOT = STAGE.parents[1]
BASELINE = ROOT / "daily-review-refresh-20261211"
if BASELINE.is_dir():
    sys.path.insert(0, str(BASELINE))
    import extract_poc
else:
    # 新设备只保留 Git 仓库时，使用仓库内的导出器。
    sys.path.insert(0, str(ROOT / "quote_review" / "poc_stage"))
    import extract_poc


def append_quotes(old_path: Path, new_path: Path, path: Path) -> None:
    with old_path.open("rb") as old, new_path.open("rb") as delta, path.open("wb") as target:
        header = old.readline()
        if delta.readline() != header:
            raise ValueError("增量行情的字段与历史行情不一致")
        target.write(header)
        copyfileobj(old, target)
        copyfileobj(delta, target)


def main() -> None:
    parser = argparse.ArgumentParser(description="按已收盘日期补充主板复盘行情")
    parser.add_argument("day", type=date.fromisoformat)
    parser.add_argument("--baseline", type=Path, default=BASELINE)
    args = parser.parse_args()
    day = args.day
    baseline = args.baseline.resolve()
    history = baseline if (baseline / "factor-history-quotes.csv").is_file() else STAGE
    with (baseline / "calendar_poc.csv").open(encoding="utf-8-sig", newline="") as handle:
        baseline_days = [row["trade_date"] for row in csv.DictReader(handle)]
    if day.isoformat() <= baseline_days[-1]:
        raise ValueError("增量日期必须晚于历史截止日期")
    refresh = ROOT / f"daily-review-refresh-{day:%Y%m%d}"
    refresh.mkdir(exist_ok=True)
    with TemporaryDirectory(dir=refresh) as directory:
        scratch = Path(directory)
        engine = extract_poc.create_catalog_engine(login_timeout=5, query_timeout=60)
        try:
            with engine.connect() as connection:
                query = f"""SELECT PUB_DT FROM Howgow.dbo.TradeCalendar
WHERE PUB_DT > '{baseline_days[-1].replace('-', '')}' AND PUB_DT <= '{day:%Y%m%d}' AND IS_VLD=1 AND F2010=1
ORDER BY PUB_DT"""
                observed = [value.date() if hasattr(value, "date") else value
                            for (value,) in extract_poc.read_production(connection, query)]
                if not observed or observed[-1] != day:
                    raise ValueError(f"{day} 不是行情源的有效交易日")
                sources = extract_poc.load_sources(connection, observed)
        finally:
            engine.dispose()
        original = extract_poc.STAGING
        try:
            extract_poc.STAGING = scratch
            counts, gaps = extract_poc.extract_quotes(sources, observed)
        finally:
            extract_poc.STAGING = original
        for valid_day, counts_day in counts.items():
            if counts_day["rows"] < 2800 or counts_day["adjusted_unavailable"] >= 30 or counts_day["limited"] < 2700:
                raise ValueError(f"{valid_day} 行情源当日覆盖不足：{dict(counts_day)}")
        for name, calendar_path, quotes_path in [
            ("", baseline / "calendar_poc.csv", baseline / "quotes_poc.csv"),
            ("factor-history-", history / "factor-history-calendar.csv", history / "factor-history-quotes.csv"),
        ]:
            calendar_name = name + "calendar.csv" if name else "calendar_poc.csv"
            quotes_name = name + "quotes.csv" if name else "quotes_poc.csv"
            with calendar_path.open(encoding="utf-8-sig", newline="") as handle:
                previous = [row["trade_date"] for row in csv.DictReader(handle)]
            with (scratch / calendar_name).open("w", encoding="utf-8-sig", newline="") as handle:
                writer = csv.writer(handle)
                writer.writerow(["trade_date"])
                writer.writerows((item,) for item in previous + [item.isoformat() for item in observed])
            # Use a separate short snapshot name while the existing extractor's CSV remains the delta.
            append_quotes(quotes_path, scratch / "quotes_poc.csv", scratch / (quotes_name + ".merged"))
            (scratch / calendar_name).replace(refresh / calendar_name)
            (scratch / (quotes_name + ".merged")).replace(refresh / quotes_name)
        (scratch / "quotes_poc.csv").replace(refresh / "quotes_increment.csv")
        print(f"主板行情已补齐至 {day}，新增 {sum(day_counts['rows'] for day_counts in counts.values()):,} 行")
        print(f"涨跌停价缺失或冲突的合规证券 {len(gaps)} 条")


if __name__ == "__main__":
    main()

