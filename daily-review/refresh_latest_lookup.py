import json
import sys
from pathlib import Path

stage = Path.cwd()
root = stage.parents[1]
baseline = root / "daily-review-refresh-20261211"
refresh = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else root / "daily-review-refresh-20261214"
sys.path.insert(0, str(baseline))
import build_stock_lookup as lookup

review = json.loads((refresh / "daily_review_market_cap.json").read_text(encoding="utf-8-sig"))
day = review["end"]
review["events"] = [event for event in review["events"] if event["date"] == day]
output = refresh / "lookup-increment.json"
from shutil import copyfile
from tempfile import TemporaryDirectory

with TemporaryDirectory(dir=refresh) as directory:
    work = Path(directory)
    (work / "daily_review_market_cap.json").write_text(json.dumps(review, ensure_ascii=False), encoding="utf-8")
    copyfile(refresh / "quotes_increment.csv", work / "quotes_poc.csv")
    lookup.STAGING = work
    lookup.OUTPUT = output
    lookup.build_payload()
base_lookup = Path(sys.argv[2]).resolve() if len(sys.argv) > 2 else stage / "stock-lookup-data.json"
prior = json.loads(base_lookup.read_text(encoding="utf-8-sig"))
increment = json.loads(output.read_text(encoding="utf-8"))
assert increment["dates"] == [day] and day > prior["dates"][-1]
for symbol in prior["stocks"].keys() & increment["stocks"].keys():
    if prior["stocks"][symbol]["listDate"] != increment["stocks"][symbol]["listDate"]:
        raise ValueError(f"证券上市日期冲突 {symbol}")
prior["dates"].append(day)
prior["days"][day] = increment["days"][day]
prior["stocks"].update(increment["stocks"])
prior["concepts"].update(increment["concepts"])
target = refresh / "stock-lookup-data.json"
target.write_text(json.dumps(prior, ensure_ascii=False, separators=(",", ":"), allow_nan=False), encoding="utf-8")
