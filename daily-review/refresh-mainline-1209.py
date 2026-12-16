import json
from pathlib import Path


def load(path: Path) -> dict:
    return json.loads(path.read_text(encoding="utf-8-sig"))


def update_memberships(intervals: list[list], active_codes: list[str], day: str) -> list[list]:
    active = set(active_codes)
    existing = set()
    for record in intervals:
        code, since, until = record
        if since <= day and (until is None or day < until):
            if code in active:
                existing.add(code)
            else:
                record[2] = day
    intervals.extend([code, day, None] for code in sorted(active - existing))
    return intervals


def main() -> None:
    stage = Path(__file__).resolve().parent
    refresh = stage.parents[1] / "daily-review-refresh-20261209"
    factor = load(refresh / "limit-factor-data.json")
    event_memberships = load(refresh / "limit-factor-concepts-cls.json")["membersByDate"]
    old = load(stage / "mainline-stocks.json")
    new = load(stage / "mainline-new-history-1209.json")
    today = load(stage / "mainline-today-1209.json")
    concepts = load(stage / "concept-stock-daily-returns-1209.json")
    day = factor["dates"][-1]
    assert day == today["date"] == concepts["dates"][-1]
    assert factor["dates"][:-1] == old["dates"] == new["dates"]
    historical = old["stocks"] | new["stocks"]
    assert set(historical) == set(factor["securities"])
    active_today = today.get("activeCodes", {})
    for symbol, row in historical.items():
        row["returns"].append(today["returns"].get(symbol))
        row["caps"].append(today["caps"].get(symbol))
        if symbol in active_today:
            update_memberships(row["memberships"], active_today[symbol], day)
        elif symbol in event_memberships[day]:
            update_memberships(row["memberships"], event_memberships[day][symbol], day)

    weights = old["conceptWeights"]
    for code in concepts["concepts"]:
        if code not in weights:
            weights[code] = [None] * len(old["dates"])
        weights[code].append(today["conceptWeights"].get(code))
    assert all(len(series) == len(factor["dates"]) for series in weights.values())
    assert all(len(series["returns"]) == len(factor["dates"]) == len(series["caps"]) for series in historical.values())
    updated = {"dates": factor["dates"], "stocks": historical, "conceptWeights": weights}
    (stage / "mainline-stocks-1209.json").write_text(
        json.dumps(updated, ensure_ascii=False, separators=(",", ":")), encoding="utf-8"
    )
    print(f"{day} {len(historical)} 只个股，{len(weights)} 个概念窗口")


if __name__ == "__main__":
    main()
