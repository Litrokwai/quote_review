"""合并每日复盘与因子模块，生成可离线打开的页面。"""

import re
import csv
import json
import runpy
import argparse
from html import escape
from concept_groups import DEFAULT_MAPPING, build as build_groups, render_board
from pathlib import Path

from selected_signals import build_selected_signals
from seal_strength_signal import build_seal_strength_signal
from bottom_reversal import build as build_reversal
from bottom_reversal import build_backtest as build_reversal_backtest
from stock_concept_attribution import build_stock_concept_attribution
from stock_similarity import build_stock_similarity
from stock_driver import build_stock_driver
from stock_limit_history import build_stock_limit_history


def script_json(path: Path) -> str:
    data = json.loads(path.read_text(encoding="utf-8-sig"))
    return json.dumps(data, ensure_ascii=False, separators=(",", ":")).replace("<", r"\u003c")


def industry_view(concept_view: str) -> str:
    panel = concept_view.replace("factor-concepts-", "factor-industries-")
    panel = re.sub(
        r'(id|for|aria-labelledby)="concept-relations-([^"]+)"',
        r'\1="industry-relations-\2"',
        panel,
    )
    return panel.replace("概念联动", "行业相关性").replace("概念", "行业")


def build_factor_backtest(stage: Path, refresh: Path, review: dict) -> tuple[dict, Path]:
    sources = runpy.run_path(str(stage / "build-limit-factors.py"))
    with (refresh / "calendar_poc.csv").open(encoding="utf-8-sig", newline="") as handle:
        review_calendar = [row["trade_date"] for row in csv.DictReader(handle)]
    calendar = review_calendar
    quotes_path = refresh / "quotes_poc.csv"
    history_start = calendar[0]
    history_dir = refresh if (refresh / "factor-history-calendar.csv").is_file() else stage
    history_calendar_path = history_dir / "factor-history-calendar.csv"
    history_quotes_path = history_dir / "factor-history-quotes.csv"
    if history_calendar_path.is_file() and history_quotes_path.is_file():
        with history_calendar_path.open(encoding="utf-8-sig", newline="") as handle:
            history = [row["trade_date"] for row in csv.DictReader(handle)]
        if len(history) > len(review_calendar) and history[-len(review_calendar):] == review_calendar:
            if history != sorted(set(history)):
                raise ValueError("因子回测交易日历必须递增且唯一")
            calendar = history
            quotes_path = history_quotes_path
            history_start = calendar[1]
    quotes = sources["load_quotes"](quotes_path, calendar)
    payload = sources["build_payload"](calendar, review, quotes, backtest=True)
    payload["historyStart"] = history_start
    return payload, quotes_path


def main() -> None:
    stage = Path(__file__).resolve().parent
    root = stage.parent
    parser = argparse.ArgumentParser(description="生成离线复盘页面")
    parser.add_argument("--refresh", type=Path, help="已完成所有增量任务的快照目录")
    args = parser.parse_args()
    updated = args.refresh.resolve() if args.refresh else root / 'snapshots' / '2026-12-16'
    refresh = snapshot = updated
    embedded = json.loads((refresh / "daily_review_market_cap.json").read_text(encoding="utf-8-sig"))
    lookup = json.loads((snapshot / "stock-lookup-data.json").read_text(encoding="utf-8-sig"))
    for event in embedded["events"]:
        quote = lookup["days"].get(event["date"], {}).get(event["symbol"])
        if quote and quote[4] is not None:
            event["marketCap"] = quote[4]
    embedded["dates"] = sorted({event["date"] for event in embedded["events"]})
    concept_view = (stage / "concept-relations.html").read_text(encoding="utf-8-sig")
    factor_backtest, backtest_quotes_path = build_factor_backtest(stage, refresh, embedded)
    reversal = build_reversal(refresh, embedded)
    reversal["backtest"] = build_reversal_backtest(backtest_quotes_path, factor_backtest)
    seal_strength = build_seal_strength_signal(snapshot, factor_backtest, embedded)
    selected_signals = build_selected_signals(stage, backtest_quotes_path, factor_backtest, seal_strength, refresh=updated)
    suffix = embedded["end"][5:].replace("-", "")
    industry_returns = stage / f"industry-daily-returns-{suffix}.json"
    industry_input = stage / (f"industry-strength-input-{suffix}.json" if updated else "industry-strength-input.json")
    driver_history = {}
    stock_similarity, similarity_bars = build_stock_similarity(
        backtest_quotes_path, factor_backtest["dates"], lookup,
        attribution_input=snapshot / "stock-concept-attribution-input.json",
        industry_input=industry_input, industry_returns=industry_returns,
        driver_history=driver_history,
    )
    stock_limit_history = build_stock_limit_history(stage, backtest_quotes_path, factor_backtest["dates"])
    board = render_board(build_groups(snapshot, DEFAULT_MAPPING))
    replacements = {
        "__GROUP_BOARD__": escape(board),
        "__LINKAGE_CSS__": (stage / 'linkage.css').read_text(encoding='utf-8-sig'),
        "__LINKAGE_VIEW__": (stage / 'linkage.html').read_text(encoding='utf-8-sig'),
        "__LINKAGE_JS__": (stage / 'linkage.js').read_text(encoding='utf-8-sig'),
        "__EMBEDDED_DATA__": json.dumps(embedded, ensure_ascii=False, separators=(",", ":")).replace("<", r"\u003c"),
        "__DATA_LAYER__": (stage / "daily-review-data.js").read_text(encoding="utf-8-sig"),
        "__UI_LAYER__": "\n".join((stage / name).read_text(encoding="utf-8-sig")
                                 for name in ("market-feedback.js", "seal-orders.js", "daily-review-ui.js")),
        "__FACTOR_STYLES__": "\n".join((stage / name).read_text(encoding="utf-8-sig")
                                          for name in ("limit-factor.css", "concept-relations.css",
                                                       "relations-combobox.css", "relations-chart-pointer.css", "mainline.css", "industry-market.css")),
        "__SENTIMENT_VIEW__": (stage / "market-sentiment.html").read_text(encoding="utf-8-sig"),
        "__SENTIMENT_STYLES__": (stage / "market-sentiment.css").read_text(encoding="utf-8-sig"),
        "__FEEDBACK_STYLES__": (stage / "market-feedback.css").read_text(encoding="utf-8-sig"),
        "__DAILY_LIMIT_CONCEPTS_VIEW__": (stage / "daily-limit-concepts.html").read_text(encoding="utf-8-sig"),
        "__DAILY_LIMIT_CONCEPTS_STYLES__": (stage / "daily-limit-concepts.css").read_text(encoding="utf-8-sig"),
        "__DAILY_LIMIT_CONCEPTS_DATA__": json.dumps(
            build_stock_concept_attribution(snapshot, embedded),
            ensure_ascii=False, separators=(",", ":"), allow_nan=False,
        ).replace("<", r"\u003c"),
        "__REVERSAL_VIEW__": (stage / "bottom-reversal.html").read_text(encoding="utf-8-sig"),
        "__SELECTED_SIGNAL_VIEW__": (stage / "selected-signals.html").read_text(encoding="utf-8-sig"),
        "__SELECTED_SIGNAL_STYLES__": (stage / "selected-signals.css").read_text(encoding="utf-8-sig"),
        "__SELECTED_SIGNAL_DATA__": json.dumps(selected_signals, ensure_ascii=False, separators=(",", ":"),
                                              allow_nan=False).replace("<", r"\u003c"),
        "__REVERSAL_STYLES__": (stage / "bottom-reversal.css").read_text(encoding="utf-8-sig"),
        "__REVERSAL_DATA__": json.dumps(reversal, ensure_ascii=False,
                                       separators=(",", ":"), allow_nan=False).replace("<", r"\u003c"),
        "__REVIEW_OVERVIEW__": (stage / "review-overview.html").read_text(encoding="utf-8-sig"),
        "__STOCK_SIMILARITY_VIEW__": (stage / "stock-similarity.html").read_text(encoding="utf-8-sig"),
        "__STOCK_SIMILARITY_STYLES__": (stage / "stock-similarity.css").read_text(encoding="utf-8-sig"),
        "__STOCK_SIMILARITY_BARS__": json.dumps(similarity_bars, separators=(",", ":"), allow_nan=False),
        "__STOCK_SIMILARITY_DATA__": json.dumps(stock_similarity,
                                               ensure_ascii=False, separators=(",", ":"), allow_nan=False).replace("<", r"\u003c"),
        "__STOCK_DRIVER_VIEW__": (stage / "stock-driver.html").read_text(encoding="utf-8-sig"),
        "__STOCK_DRIVER_STYLES__": (stage / "stock-driver.css").read_text(encoding="utf-8-sig"),
        "__STOCK_DRIVER_DATA__": json.dumps(
            build_stock_driver(
                snapshot / "stock-driver-input.json", stock_similarity,
                driver_history=driver_history,
                stock_profiles=lookup["stocks"], trading_calendar=stock_limit_history["dates"],
            ),
            ensure_ascii=False, separators=(",", ":"), allow_nan=False,
        ).replace("<", r"\u003c"),
        "__STOCK_LIMIT_HISTORY_DATA__": json.dumps(
            stock_limit_history,
            ensure_ascii=False, separators=(",", ":"), allow_nan=False,
        ).replace("<", r"\u003c"),
        "__LOOKUP_VIEW__": (stage / "stock-lookup.html").read_text(encoding="utf-8-sig"),
        "__LOOKUP_STYLES__": "\n".join((stage / name).read_text(encoding="utf-8-sig")
                                       for name in ("stock-lookup.css", "daily-mainlines.css", "review-overview.css")),
        "__LOOKUP_DATA__": json.dumps(lookup, ensure_ascii=False, separators=(",", ":")).replace("<", r"\u003c"),
        "__SEAL_ORDERS_DATA__": script_json(snapshot / "seal-orders.json"),
        "__FEEDBACK_VIEW__": (stage / "market-feedback.html").read_text(encoding="utf-8-sig"),
        "__MARKET_BREADTH__": script_json(snapshot / "market-breadth.json"),
        "__MARKET_TURNOVER__": script_json(refresh / "market-turnover.json")
        if (refresh / "market-turnover.json").is_file() else '{"days":{}}',
        "__FACTOR_VIEW__": (stage / "limit-factor.html").read_text(encoding="utf-8-sig"),
        "__CONCEPT_VIEW__": concept_view,
        "__MAINLINE_VIEW__": (stage / "mainline.html").read_text(encoding="utf-8-sig"),
        "__DAILY_MAINLINES_VIEW__": (stage / "daily-mainlines.html").read_text(encoding="utf-8-sig"),
        "__INDUSTRY_VIEW__": industry_view(concept_view),
        "__MARKET_VIEW__": (stage / "industry-market.html").read_text(encoding="utf-8-sig"),
        "__FACTOR_LAYER__": (stage / "limit-factor-ui.js").read_text(encoding="utf-8-sig"),
        "__FACTOR_DATA__": script_json(refresh / "limit-factor-data.json"),
        "__FACTOR_BACKTEST__": json.dumps(factor_backtest, ensure_ascii=False, separators=(",", ":"),
                                         allow_nan=False).replace("<", r"\u003c"),
        "__MAINLINE_STOCKS__": script_json(snapshot / ("mainline-stocks.json" if updated else "mainline-stocks-1211.json")),
        "__MAINLINE_ELIGIBLE__": script_json(snapshot / ("mainline-eligible-members.json" if updated else "mainline-eligible-members-1211.json")),
        "__MAINLINE_LAYER__": "\n".join((stage / name).read_text(encoding="utf-8-sig")
                                        for name in ("mainline-data.js", "mainline-roles.js", "mainline-ui.js",
                                                     "daily-mainlines.js", "stock-lookup.js", "review-overview.js", "bottom-reversal.js",
                                                     "daily-limit-concepts.js", "selected-signals.js", "market-sentiment.js",
                                                     "stock-similarity.js", "stock-driver.js")),
        "__FACTOR_CONCEPTS__": script_json(refresh / "limit-factor-concepts-cls.json"),
        "__CONCEPT_RETURNS__": script_json(snapshot / ("concept-stock-daily-returns.json" if updated else "concept-stock-daily-returns-1211.json")),
        "__INDUSTRY_RETURNS__": script_json(industry_returns),
        "__MARKET_RETURNS__": script_json(stage / f"market-daily-returns-{suffix}.json"),
        "__CONCEPT_MATH__": (stage / "concept-relations-data.js").read_text(encoding="utf-8-sig"),
        "__CONCEPT_LAYER__": "\n".join((stage / name).read_text(encoding="utf-8-sig")
                                       for name in ("relations-combobox.js", "relations-chart-pointer.js",
                                                    "concept-relations-ui.js", "industry-market-ui.js")),
    }
    html = (stage / "daily-review-template.html").read_text(encoding="utf-8-sig")
    for marker, value in replacements.items():
        if html.count(marker) != 1:
            raise ValueError(f"页面模板标记应只出现一次 {marker}")
        html = html.replace(marker, value)
    (root / "daily-market-review.html").write_text(html, encoding="utf-8")


if __name__ == "__main__":
    main()
