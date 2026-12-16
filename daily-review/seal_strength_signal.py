"""按主板收盘涨停样本计算日榜封单强度和首次封板时段。"""

from __future__ import annotations

import csv
import json
from collections.abc import Iterable
from datetime import time
from decimal import Decimal, InvalidOperation
from math import isfinite
from pathlib import Path


def parse_amount(value: object) -> Decimal | None:
    if value is None or value == "":
        return None
    try:
        amount = Decimal(str(value))
    except InvalidOperation:
        return None
    return amount if amount.is_finite() and amount >= 0 else None


def classify_first_seal(value: object) -> tuple[str, str, str] | None:
    if not isinstance(value, str) or len(value) != 8 or value[2] != ":" or value[5] != ":":
        return None
    try:
        stamp = time.fromisoformat(value)
    except ValueError:
        return None

    if time(9, 25) <= stamp <= time(11, 30):
        band = "early-am" if stamp < time(10, 30) else "late-am"
        return "am", value, band
    if time(13) <= stamp <= time(15):
        band = "early-pm" if stamp < time(14) else "late-pm"
        return "pm", value, band
    return None


def inclusive_q75(values: list[Decimal]) -> Decimal:
    """采用包含端点的线性插值，与 PERCENTILE.INC(…, 0.75) 一致。"""
    ordered = sorted(values)
    index, remainder = divmod(3 * (len(ordered) - 1), 4)
    lower = ordered[index]
    if not remainder:
        return lower
    upper = ordered[index + 1]
    return lower + (upper - lower) * remainder / 4


def build_seal_strength(records: Iterable[dict], orders: dict[str, dict]) -> dict:
    """返回按日期计算的封板覆盖率、阈值和有效股票信号。"""
    by_date: dict[str, dict] = {}
    candidates: dict[str, dict] = {}
    seen: set[tuple[str, str]] = set()
    for event in records:
        if event.get("direction", "up") != "up" or event.get("sealed") is not True:
            continue
        day, symbol = event["date"], event["symbol"]
        if (day, symbol) in seen:
            raise ValueError(f"封单信号的收盘涨停事件重复：{day} {symbol}")
        seen.add((day, symbol))
        if day not in by_date:
            by_date[day] = {
                "coverage": dict.fromkeys(("closed", "checked", "matched", "am", "pm", "amStrong", "pmStrong"), 0),
                "threshold": None,
                "signals": {},
            }
        coverage = by_date[day]["coverage"]
        coverage["closed"] += 1
        order = orders.get(f"{day}|{symbol}|up", {})
        order_amount = parse_amount(order.get("amount"))
        if order_amount is None:
            continue
        traded_amount = parse_amount(event.get("amount"))
        first_seal = classify_first_seal(order.get("firstSealTime")) or classify_first_seal(event.get("firstSealTime"))
        if not traded_amount or first_seal is None:
            continue
        ratio = order_amount / traded_amount
        if not isfinite(float(ratio)):
            continue
        session, first_time, band = first_seal
        candidates.setdefault(day, {})[symbol] = (session, first_time, band, ratio)

    for day, stocks in candidates.items():
        record = by_date[day]
        threshold = inclusive_q75([ratio for _, _, _, ratio in stocks.values()])
        record["threshold"] = float(threshold)
        coverage = record["coverage"]
        coverage["checked"] = len(stocks)
        for symbol, (session, first_time, band, ratio) in stocks.items():
            strong = ratio >= threshold
            record["signals"][symbol] = {
                "session": session, "time": first_time, "band": band, "ratio": float(ratio), "strong": strong,
            }
            coverage[session] += 1
            if strong:
                coverage["matched"] += 1
                coverage[session + "Strong"] += 1
    return {day: record for day, record in by_date.items() if record["coverage"]["checked"]}


def build_seal_strength_signal(stage: Path, factor: dict, review: dict) -> dict:
    """使用复权回测同源日线的原始成交额，以及日榜同日同股的封板数据。"""
    sealed_events = [event for event in factor["events"] if event["sealed"]]
    sealed_keys = {(event["date"], event["symbol"]) for event in sealed_events}
    first_times = {
        (event["date"], event["symbol"]): event.get("firstSealTime")
        for event in review["events"] if event["direction"] == "up" and event["sealed"]
    }
    order_path = stage / "seal-orders.json"
    orders = json.loads(order_path.read_text(encoding="utf-8-sig"), parse_float=Decimal)["orders"]
    history_path = stage / "seal-strength-input.json"
    if history_path.is_file():
        historical = json.loads(history_path.read_text(encoding="utf-8-sig"), parse_float=Decimal)["orders"]
        for key, order in historical.items():
            combined = orders.setdefault(key, {})
            combined["firstSealTime"] = order.get("firstSealTime")
            if parse_amount(order.get("amount")) is not None:
                combined["amount"] = order["amount"]

    amount_by_key: dict[tuple[str, str], str] = {}
    with (stage / "factor-history-quotes.csv").open(encoding="utf-8-sig", newline="") as file:
        for row in csv.DictReader(file):
            key = (row["trade_date"], row["symbol"])
            if key not in sealed_keys:
                continue
            if key in amount_by_key:
                raise ValueError(f"封单信号的成交额重复：{key[0]} {key[1]}")
            amount_by_key[key] = row["amount"]

    records = []
    for event in sealed_events:
        key = (event["date"], event["symbol"])
        records.append({**event, "amount": amount_by_key.get(key), "firstSealTime": first_times.get(key)})
    return build_seal_strength(records, orders)
