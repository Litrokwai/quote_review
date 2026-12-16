"""Classify limit-price events and measure next-market-day outcomes."""

from __future__ import annotations

from collections import deque
from collections.abc import Iterable, Iterator
from dataclasses import dataclass
from datetime import date
from decimal import Decimal
from itertools import chain, groupby, pairwise


DIRECTIONS = ("up", "down")
WINDOWS = ((3, 2), (4, 3), (5, 3), (5, 4))
DETAIL_FIELDS = (
    "trade_date",
    "symbol",
    "direction",
    "pattern",
    "sealed",
    "streak",
    "attempt_streak",
    "window_tags",
    "next_trade_date",
    "next_data_status",
    "next_open_return",
    "next_high_return",
    "next_low_return",
    "next_close_return",
    "next_touched",
    "next_sealed",
)


@dataclass(frozen=True, slots=True)
class Quote:
    trade_date: date
    symbol: str
    eligible: bool
    open: Decimal | None
    high: Decimal | None
    low: Decimal | None
    close: Decimal | None
    up_limit: Decimal | None
    down_limit: Decimal | None
    up_breaks: int | None
    down_breaks: int | None
    adjustment_factor: Decimal | None

    def limit_and_extreme(self, direction: str) -> tuple[Decimal | None, Decimal | None]:
        if direction == "up":
            return self.up_limit, self.high
        return self.down_limit, self.low

    def pattern(self, direction: str, limit: Decimal) -> str:
        if self.close != limit:
            return "failed"
        if self.open == self.high == self.low == limit:
            return "one_price"
        breaks = self.up_breaks if direction == "up" else self.down_breaks
        if self.open == limit or (breaks is not None and breaks > 0):
            return "resealed"
        if breaks == 0:
            return "natural"
        return "unknown"


def _window_tags(recent_seals: deque[int], day_index: int) -> tuple[str, ...]:
    tags = []
    for days, boards in WINDOWS:
        first_day = day_index - days + 1
        if first_day in recent_seals:
            earlier_boards = sum(index >= first_day for index in recent_seals)
            if earlier_boards == boards - 1:
                tags.append(f"{days}d{boards}b")
    return tuple(tags)


def _next_outcome(
    quote: Quote, next_quote: Quote | None, next_day: date | None, direction: str
) -> dict:
    status = "pending" if next_day is None else "no_quote"
    open_return = high_return = low_return = close_return = None
    touched = sealed = None

    if next_quote is not None and next_quote.trade_date == next_day:
        next_open, next_high, next_low, next_close = (
            next_quote.open,
            next_quote.high,
            next_quote.low,
            next_quote.close,
        )
        if all(price is not None for price in (next_open, next_high, next_low, next_close)):
            status = "quote"
            if quote.adjustment_factor is not None and next_quote.adjustment_factor is not None:
                base = quote.close * quote.adjustment_factor
                factor = next_quote.adjustment_factor
                open_return = next_open * factor / base - 1
                high_return = next_high * factor / base - 1
                low_return = next_low * factor / base - 1
                close_return = next_close * factor / base - 1

            limit, extreme = next_quote.limit_and_extreme(direction)
            if limit is not None:
                touched = extreme == limit
                sealed = next_close == limit

    return {
        "next_trade_date": next_day,
        "next_data_status": status,
        "next_open_return": open_return,
        "next_high_return": high_return,
        "next_low_return": low_return,
        "next_close_return": close_return,
        "next_touched": touched,
        "next_sealed": sealed,
    }


def iter_events(quotes: Iterable[Quote], calendar: list[date]) -> Iterator[dict]:
    """Yield events from quotes ordered by symbol, then market trade date."""
    if any(previous >= current for previous, current in pairwise(calendar)):
        raise ValueError("Market calendar dates must be unique and increasing.")
    day_indices = {trade_date: index for index, trade_date in enumerate(calendar)}
    previous_symbol = None

    for symbol, symbol_quotes in groupby(quotes, key=lambda quote: quote.symbol):
        if previous_symbol is not None and previous_symbol >= symbol:
            raise ValueError(f"Quote symbols must be sorted: {symbol} follows {previous_symbol}.")
        previous_symbol = symbol

        recent_seals = {direction: deque(maxlen=4) for direction in DIRECTIONS}
        last_streak = dict.fromkeys(DIRECTIONS, 0)
        previous_day_index = -1

        for quote, next_quote in pairwise(chain(symbol_quotes, (None,))):
            day_index = day_indices.get(quote.trade_date)
            if day_index is None:
                raise ValueError(f"Quote {symbol} on {quote.trade_date} is outside the market calendar.")
            if day_index <= previous_day_index:
                raise ValueError(f"Quote dates must increase strictly for {symbol}: {quote.trade_date}.")
            previous_day_index = day_index
            if not quote.eligible or quote.close is None:
                continue

            for direction in DIRECTIONS:
                limit, extreme = quote.limit_and_extreme(direction)
                if limit is None or extreme != limit:
                    continue

                direction_seals = recent_seals[direction]
                attempt_streak = 1
                if direction_seals and direction_seals[-1] == day_index - 1:
                    attempt_streak += last_streak[direction]
                window_tags = _window_tags(direction_seals, day_index)
                sealed = quote.close == limit
                if sealed:
                    direction_seals.append(day_index)
                    last_streak[direction] = attempt_streak

                next_day_index = day_index + 1
                next_day = calendar[next_day_index] if next_day_index < len(calendar) else None
                yield {
                    "trade_date": quote.trade_date,
                    "symbol": quote.symbol,
                    "direction": direction,
                    "pattern": quote.pattern(direction, limit),
                    "sealed": sealed,
                    "streak": attempt_streak if sealed else 0,
                    "attempt_streak": attempt_streak,
                    "window_tags": window_tags,
                    **_next_outcome(quote, next_quote, next_day, direction),
                }


def analyze(quotes: Iterable[Quote], calendar: list[date]) -> list[dict]:
    return list(iter_events(quotes, calendar))
