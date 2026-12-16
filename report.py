from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass, field
from datetime import date
from decimal import Decimal
from statistics import median
from typing import Iterable


PRICE_FIELDS = ("open", "high", "low", "close")
CONFIRMED_PATTERNS = ("one_price", "natural", "resealed", "failed")
SUMMARY_FIELDS = (
    "scope",
    "direction",
    "pattern",
    "board_basis",
    "board_count",
    "outcome",
    "period_start",
    "period_end",
    "first_event_date",
    "last_event_date",
    "event_count",
    "next_price_count",
    "next_touch_count",
    "next_seal_count",
    "next_open_median_pct",
    "next_high_median_pct",
    "next_low_median_pct",
    "next_close_median_pct",
    "next_close_positive_pct",
    "next_touch_pct",
    "next_seal_pct",
)


def _percent(value: Decimal) -> Decimal:
    return round(value * 100, 4)


def _share(hits: int, total: int) -> Decimal | None:
    return _percent(Decimal(hits) / total) if total else None


@dataclass
class _Group:
    first_date: date | None = None
    last_date: date | None = None
    event_count: int = 0
    returns: dict[str, list[Decimal]] = field(
        default_factory=lambda: {name: [] for name in PRICE_FIELDS}
    )
    touch_count: int = 0
    touch_hits: int = 0
    seal_count: int = 0
    seal_hits: int = 0

    def add(self, event: dict) -> None:
        day = event["trade_date"]
        if self.first_date is None or day < self.first_date:
            self.first_date = day
        if self.last_date is None or day > self.last_date:
            self.last_date = day
        self.event_count += 1

        for name, values in self.returns.items():
            value = event[f"next_{name}_return"]
            if value is not None:
                values.append(value)

        touched = event["next_touched"]
        if touched is not None:
            self.touch_count += 1
            self.touch_hits += int(touched)
        sealed = event["next_sealed"]
        if sealed is not None:
            self.seal_count += 1
            self.seal_hits += int(sealed)

    def metrics(self) -> dict:
        close_returns = self.returns["close"]
        medians = {
            f"next_{name}_median_pct": _percent(median(values)) if values else None
            for name, values in self.returns.items()
        }
        return {
            "first_event_date": self.first_date,
            "last_event_date": self.last_date,
            "event_count": self.event_count,
            "next_price_count": len(close_returns),
            "next_touch_count": self.touch_count,
            "next_seal_count": self.seal_count,
            **medians,
            "next_close_positive_pct": _share(
                sum(value > 0 for value in close_returns), len(close_returns)
            ),
            "next_touch_pct": _share(self.touch_hits, self.touch_count),
            "next_seal_pct": _share(self.seal_hits, self.seal_count),
        }


def summarize(
    events: Iterable[dict],
    *,
    start: date,
    end: date,
    comparable_start: date | None,
    comparable_end: date | None,
) -> list[dict]:
    if end < start:
        raise ValueError("报告结束日期早于开始日期。")
    if (comparable_start is None) != (comparable_end is None):
        raise ValueError("四种板型的比较区间须同时提供开始和结束日期。")

    periods = {"all_history": (start, end)}
    if comparable_start is not None and comparable_end is not None:
        if comparable_end < comparable_start:
            raise ValueError("板型比较结束日期早于开始日期。")
        comparison_start = max(start, comparable_start)
        comparison_end = min(end, comparable_end)
        if comparison_start <= comparison_end:
            periods["four_pattern_comparison"] = (comparison_start, comparison_end)

    groups: dict[tuple[str, str, str, str, int | str, str], _Group] = defaultdict(_Group)
    compare_period = periods.get("four_pattern_comparison")
    for event in events:
        day = event["trade_date"]
        if not start <= day <= end:
            continue

        pattern = event["pattern"]
        selections = [("all_history", "all")]
        if pattern in {"one_price", "failed", "unknown"}:
            selections.append(("all_history", pattern))
        if compare_period and compare_period[0] <= day <= compare_period[1]:
            if pattern in CONFIRMED_PATTERNS:
                selections.append(("four_pattern_comparison", pattern))

        outcome = "sealed" if event["sealed"] else "failed"
        height = event["streak"] if event["sealed"] else event["attempt_streak"]
        tags = [("streak", height)]
        tags.extend(("window", tag) for tag in dict.fromkeys(event["window_tags"]))
        for scope, selected_pattern in selections:
            for basis, board_count in tags:
                key = (scope, event["direction"], selected_pattern, basis, board_count, outcome)
                groups[key].add(event)

    rows = []
    for key, group in sorted(groups.items()):
        scope, direction, pattern, basis, board_count, outcome = key
        period_start, period_end = periods[scope]
        rows.append(
            {
                "scope": scope,
                "direction": direction,
                "pattern": pattern,
                "board_basis": basis,
                "board_count": board_count,
                "outcome": outcome,
                "period_start": period_start,
                "period_end": period_end,
                **group.metrics(),
            }
        )
    return rows
