"""组装放量突破、封单强度与相对行业强势的涨停事件样本。"""

from pathlib import Path
from collections import defaultdict

from bottom_reversal import load_candidate_quotes, price
from industry_strength_signal import build_industry_strength_signal


BACKTEST_SESSIONS = 100
BREAKOUT_WINDOW = 20
VOLUME_WINDOW = 5
MIN_VOLUME_MULTIPLE = 1.5


def breakout_metrics(
    quotes: dict[tuple[str, str], dict[str, str]], symbol: str, calendar: list[str], index: int,
) -> dict[str, float] | None:
    prior = [quotes.get((day, symbol)) for day in calendar[index - BREAKOUT_WINDOW:index]]
    today = quotes.get((calendar[index], symbol))
    if today is None or len(prior) != BREAKOUT_WINDOW or any(row is None for row in prior):
        return None
    high_prices = [price(row, "adj_high") for row in prior]
    recent_volume = [price(row, "volume") for row in prior[-VOLUME_WINDOW:]]
    closing, volume = price(today, "adj_close"), price(today, "volume")
    if min(*high_prices, *recent_volume, closing, volume) <= 0:
        return None
    return {
        "gain": closing / max(high_prices) - 1,
        "volumeMultiple": volume / (sum(recent_volume) / VOLUME_WINDOW),
    }


def build_selected_signals(
    stage: Path, quotes_path: Path, factor: dict, seal: dict, *, refresh: Path | None = None,
) -> dict:
    calendar = factor["dates"]
    positions = {day: index for index, day in enumerate(calendar)}
    dates = calendar[BREAKOUT_WINDOW:][-BACKTEST_SESSIONS:]
    industry = build_industry_strength_signal(stage, factor, refresh=refresh)["days"]
    sealed_by_day = defaultdict(list)
    for event in factor["events"]:
        if event["sealed"] and event["date"] in dates:
            sealed_by_day[event["date"]].append(event)
    symbols = {event["symbol"] for rows in sealed_by_day.values() for event in rows}
    quotes = load_candidate_quotes(quotes_path, symbols)
    coverage = {"breakout": {}, "seal": {}, "industry": {}}
    events = []
    for day in dates:
        today = sealed_by_day[day]
        breakout_coverage = {"closed": len(today), "checked": 0, "matched": 0}
        coverage["breakout"][day] = breakout_coverage
        industry_day = industry.get(day)
        if industry_day is not None:
            coverage["industry"][day] = {
                "closed": len(today), "checked": industry_day["checked"], "matched": len(industry_day["signals"]),
            }
        seal_day = seal.get(day)
        if seal_day is not None:
            coverage["seal"][day] = seal_day["coverage"]
        for event in today:
            symbol = event["symbol"]
            entry = {
                "date": day, "symbol": symbol, "name": factor["securities"].get(symbol, {}).get("name", symbol),
                "forwardClose": event["forwardClose"],
            }
            measured = breakout_metrics(quotes, symbol, calendar, positions[day])
            if measured is not None:
                breakout_coverage["checked"] += 1
                if measured["gain"] > 0 and measured["volumeMultiple"] >= MIN_VOLUME_MULTIPLE:
                    breakout_coverage["matched"] += 1
                    entry["breakout"] = measured
            strength = industry_day["signals"].get(symbol) if industry_day else None
            if strength is not None:
                entry["industry"] = {
                    "name": strength["industry"], "excess": strength["excess"] / 100,
                    "rank": strength["rank"], "universe": industry_day["coveredCount"],
                }
            if seal_day and symbol in seal_day["signals"]:
                entry["seal"] = seal_day["signals"][symbol]
            events.append(entry)
    return {"dates": calendar, "holdingPeriods": factor["holdingPeriods"], "events": events, "coverage": coverage}

