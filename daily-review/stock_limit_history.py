"""组装个股涨跌停事件、后续表现和对应交易日历。"""

import csv
from pathlib import Path
from decimal import Decimal
from collections import defaultdict

HOLDING_SESSIONS = (1, 3, 5)


def trading_dates(path: Path) -> list[str]:
    with path.open(encoding="utf-8-sig", newline="") as handle:
        dates = [row["trade_date"] for row in csv.DictReader(handle)]
    if dates != sorted(set(dates)):
        raise ValueError(f"涨跌停历史交易日历顺序异常 {path.name}")
    return dates


def adjusted_price(value: str) -> Decimal | None:
    if not value:
        return None
    price = Decimal(value)
    return price if price.is_finite() and price > 0 else None


def read_limit_events(
    quotes_path: Path, dates: set[str],
) -> list[tuple[str, str, str, bool, float | None, Decimal | None]]:
    events = []
    with quotes_path.open(encoding="utf-8-sig", newline="") as handle:
        for quote in csv.DictReader(handle):
            day, symbol = quote["trade_date"], quote["symbol"]
            if day not in dates:
                raise ValueError(f"涨跌停行情超出对应交易日历 {day}")
            if quote["limit_status"] != "limited":
                continue
            if 'volume' in quote and not adjusted_price(quote['volume']):
                continue
            upper, lower = Decimal(quote["up_limit"]), Decimal(quote["down_limit"])
            up = Decimal(quote["high"]) == upper
            down = Decimal(quote["low"]) == lower
            if not (up or down):
                continue
            close = Decimal(quote["close"])
            adjusted = adjusted_price(quote["adj_close"])
            previous = adjusted_price(quote["adj_prev_close"])
            change = round(float((adjusted / previous - 1) * 100), 4) if adjusted and previous else None
            if up:
                events.append((day, symbol, "up", close == upper, change, adjusted))
            if down:
                events.append((day, symbol, "down", close == lower, change, adjusted))
    return events


def load_followup_closes(paths: list[Path], keys: set[tuple[str, str]]) -> dict[tuple[str, str], Decimal]:
    closes = {}
    for path in paths:
        with path.open(encoding="utf-8-sig", newline="") as handle:
            for quote in csv.DictReader(handle):
                key = (quote["trade_date"], quote["symbol"])
                if key not in keys:
                    continue
                close = adjusted_price(quote["adj_close"])
                if close is not None:
                    if key in closes and closes[key] != close:
                        raise ValueError(f"涨跌停后续复权行情冲突 {key}")
                    closes[key] = close
    return closes


def build_stock_limit_history(stage: Path, recent_quotes: Path, recent_dates: list[str]) -> dict:
    calendar_path = stage / "stock-limit-history-calendar.csv"
    quotes_path = stage / "stock-limit-history-quotes.csv"
    followup_path = stage / "stock-limit-history-followup.csv"
    if calendar_path.exists() != quotes_path.exists():
        raise ValueError("早期涨跌停历史需要同时提供交易日历及行情")
    dates = list(recent_dates)
    events = read_limit_events(recent_quotes, set(recent_dates))
    if calendar_path.is_file():
        historical_dates = trading_dates(calendar_path)
        dates = historical_dates + dates
        events.extend(read_limit_events(quotes_path, set(historical_dates)))
    if dates != sorted(set(dates)):
        raise ValueError("涨跌停历史与近期交易日历不相容")
    date_positions = {day: index for index, day in enumerate(dates)}
    followup_dates = {
        day: [dates[position + period] if position + period < len(dates) else None for period in HOLDING_SESSIONS]
        for position, day in enumerate(dates)
    }
    wanted = {
        (followup_day, symbol)
        for day, symbol, _, _, _, close in events if close
        for followup_day in followup_dates[day] if followup_day
    }
    close_paths = [recent_quotes]
    if followup_path.is_file():
        close_paths.append(followup_path)
    elif quotes_path.is_file():
        close_paths.append(quotes_path)
    closes = load_followup_closes(close_paths, wanted)
    prior_event = None
    last_seal = {}
    stocks = defaultdict(list)
    for day, symbol, direction, sealed, change, base in sorted(events, key=lambda event: event[:3]):
        event_key = (day, symbol, direction)
        if event_key == prior_event:
            raise ValueError(f"涨跌停历史事件重复 {event_key}")
        prior_event = event_key
        streak = None
        if sealed:
            position = date_positions[day]
            key = (symbol, direction)
            prev_position, prev_streak = last_seal.get(key, (-2, 0))
            streak = prev_streak + 1 if prev_position == position - 1 else 1
            last_seal[key] = (position, streak)
        forward = []
        for followup_day in followup_dates[day]:
            close = closes.get((followup_day, symbol)) if followup_day else None
            forward.append(round(float((close / base - 1) * 100), 4) if close and base else None)
        stocks[symbol].append([day, direction, sealed, streak, change, forward])
    return {"dates": dates, "stocks": stocks}

