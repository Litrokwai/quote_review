"""按版本归并概念，生成离线看板和逐股评分。Python 3.10+。"""
import argparse
import csv
import json
import tempfile
from collections import Counter, defaultdict
from pathlib import Path
from statistics import fmean

from concept_pairs import audit
from stock_concept_attribution import active_on, aggregate_concepts, compare, load_daily_returns, WINDOW

HERE = Path(__file__).resolve().parent
LIMITS = (0.05, 0.08, 0.10, 0.15)
DEFAULT = 0.08
DEFAULT_MAPPING = HERE / 'taxonomy-review-2026-12-16-v2.tsv'


def read_json(path):
    return json.loads(path.read_text(encoding='utf-8-sig'))


def load_map(path, names):
    with path.open(encoding='utf-8-sig', newline='') as source:
        rows = list(csv.DictReader(source, delimiter='\t'))
    mapping = {row['code']: row for row in rows}
    if len(rows) != len(mapping):
        raise ValueError('概念代码重复')
    themes = {}
    for code, name in names.items():
        if code not in mapping:
            mapping[code] = dict(code=code, name=name, group=name, category='待分类', relation='独立',
                                 status='待核', cross='', reason='快照新增，需核实')
        row = mapping[code]
        if row['name'] != name or not row['group'] or row['status'] not in ('初拟', '待核', '复盘归类', '已核'):
            raise ValueError(f'请核实分类 {code} {name}')
        row['candidate'] = row['group']
        row['theme'] = row.get('theme') or row['category']
        if row['status'] == '待核':
            row['group'] = f'{name}（待核）'
            row['theme'] = '待核'
        if themes.setdefault(row['group'], row['theme']) != row['theme']:
            raise ValueError(f"同一概念组存在多个复盘方向 {row['group']}")
    return {code: mapping[code] for code in sorted(names)}


def market(path, taxonomy):
    source = read_json(path / 'stock-concept-attribution-input.json')
    with (path / 'factor-history-calendar.csv').open(encoding='utf-8-sig') as file:
        calendar = [r['trade_date'] for r in csv.DictReader(file)]
    start = calendar.index(source['first'])
    stop = calendar.index(source['last']) + 1
    days = calendar[start:stop]
    if not start or len(days) < WINDOW or calendar != sorted(set(calendar)):
        raise ValueError('交易日历或前日市值窗口不完整')
    weights = {day: source['floatCaps'][calendar[i-1]] for i, day in enumerate(days, start)}
    history = {}
    returns = load_daily_returns(path / 'factor-history-quotes.csv', days, history=history)
    intervals = defaultdict(lambda: defaultdict(set))
    for stock, code, name, begin, end in source['memberships']:
        if taxonomy[code]['name'] != name:
            raise ValueError(f'成分区间名称不符 {code}')
        intervals[stock][code].add((begin, end))
        # 同组多个有效区间只触发一次 active_on，股票市值只累加一次。
        intervals[stock]['#' + taxonomy[code]['group']].add((begin, end))
    aggregates = {d: aggregate_concepts(d, returns[d], weights[d], intervals) for d in days}
    return days, aggregates, returns, weights, intervals, history


def choose(values, union, limit):
    if len(values) == 1:
        return values[0], '单概念'
    if None not in values and max(values) - min(values) <= limit + 1e-12:
        return fmean(values), '简单平均'
    return union, '去重组合'


def assess(symbol, codes, window, market_data, taxonomy, latest, sensitivity):
    _, aggregates, returns, weights, intervals, history = market_data
    stock = symbol[:6]
    def estimate(key):
        return compare(stock, key, window, intervals[stock][key], returns, weights, aggregates, history.get(stock))

    buckets = defaultdict(list)
    for code in sorted(set(codes)):
        buckets[taxonomy[code]['group']].append(code)
    details, scores = [], []
    for group, labels in buckets.items():
        parts = [estimate(c) for c in labels]
        values = [v for v, _ in parts]
        union, pairs = estimate('#' + group) if len(labels) > 1 else (None, 0)
        score, method = choose(values, union, DEFAULT)
        if score is not None:
            scores.append(score)
        if not latest:
            continue
        for threshold in LIMITS:
            candidate, kind = choose(values, union, threshold)
            counts = sensitivity[threshold]
            counts[kind] += 1
            counts['有效'] += candidate is not None and candidate >= .4
            counts['强关联'] += candidate is not None and candidate >= .7
            counts['缺分'] += candidate is None
        text = []
        for code, (value, n) in zip(labels, parts):
            display = '缺分' if value is None else f'{value:.4f}'
            text.append(f"{taxonomy[code]['name']} {display}（{n}日）")
        if method == '去重组合':
            text.append(f'组合有效 {pairs} 日')
        spread = None if None in values else round(max(values) - min(values), 6)
        details.append(dict(组名=group, 评分=None if score is None else round(score, 7),
                            方法=method if score is not None else method+'·缺分', 极差=spread, 概念=' · '.join(text)))
    details.sort(key=lambda row: (row['评分'] is None, -(row['评分'] or 0), row['组名']))
    return dict(原始=len(set(codes)), 独立=len(buckets), 有效=sum(v >= .4 for v in scores),
                强关联=sum(v >= .7 for v in scores), 极强=sum(v >= .8 for v in scores),
                缺分=len(buckets)-len(scores), 待核=sum(taxonomy[c]['status']=='待核' for c in set(codes)),
                首位=details[0]['组名'] if scores and details else '',
                最高分=round(max(scores), 7) if scores else None, 明细=details)


def percentage(n, total):
    return round(100*n/total, 3) if total else None


def outcomes(counts, row, event):
    bucket = '全部缺分' if row['独立'] == row['缺分'] else str(min(row['强关联'], 3))
    tally = counts[bucket]
    tally['样本'] += 1
    if not event:
        return
    tally['触板'] += 1
    if event['sealed']:
        tally['封板'] += 1
        if event['nextClose'] is not None:
            tally['收益'] += event['nextClose']
            tally['收益数'] += 1
        if event['nextSealed'] is not None:
            tally['连板'] += int(event['nextSealed'])
            tally['可判'] += 1


def summarize(counts):
    for key, t in sorted(counts.items()):
        yield dict(前日强关联组数='3及以上' if key == '3' else key, 样本股日=t['样本'],
                   触板=t['触板'], 封板=t['封板'], 触板率百分比=percentage(t['触板'], t['样本']),
                   封板成功率百分比=percentage(t['封板'], t['触板']), 溢价样本=t['收益数'],
                   封板次日平均收盘涨幅百分比=round(t['收益']/t['收益数'], 3) if t['收益数'] else None,
                   连板样本=t['可判'], 连板率百分比=percentage(t['连板'], t['可判']))


def build(path, mapping):
    lookup = read_json(path / 'stock-lookup-data.json')
    review = read_json(path / 'daily_review_market_cap.json')
    taxonomy = load_map(mapping, lookup['concepts'])
    market_data = market(path, taxonomy)
    days, aggregates, returns, weights, intervals, _ = market_data
    dates = sorted(lookup['days'])
    if dates != days[-len(dates):] or dates[-1] != review['end'] or dates[0] < review['start']:
        raise ValueError('行情与复盘区间不一致')
    events = {(e['date'], e['symbol']): e for e in review['events'] if e['direction']=='up'}
    sensitivity = defaultdict(Counter)
    counts = defaultdict(Counter)
    stocks = []
    members = defaultdict(set)
    for index, day in enumerate(dates):
        stop = days.index(day)+1
        if stop < WINDOW:
            continue
        window = days[stop-WINDOW:stop]
        latest = day == dates[-1]
        print(day, flush=True)
        for symbol, quote in sorted(lookup['days'][day].items()):
            codes = quote[6]
            row = assess(symbol, codes, window, market_data, taxonomy, latest, sensitivity)
            if not latest:
                tomorrow = dates[index+1]
                if symbol in lookup['days'][tomorrow]:
                    outcomes(counts, row, events.get((tomorrow, symbol)))
                continue
            for code in codes:
                members[code].add(symbol[:6])
            event = events.get((day, symbol))
            status = ('封板' if event['sealed'] else '炸板') if event else '其他'
            stocks.append(dict(代码=symbol, 名称=lookup['stocks'][symbol]['name'], 行业=quote[5], 状态=status, **row))
    pairs = audit(taxonomy, members, days[-WINDOW:], aggregates, returns, weights, intervals)
    labels = [dict(代码=c, 概念=t['name'], 复盘方向=t['theme'], 概念组=t['group'],
                   候选组=t['candidate'] if t['status']=='待核' else '', 属性=t['category'], 关系=t['relation'],
                   交叉=t['cross'], 家数=len(members[c]), 状态=t['status'], 依据=t['reason']) for c,t in taxonomy.items()]
    trials = [dict(阈值=k, 单概念=t['单概念'], 简单平均=t['简单平均'], 去重组合=t['去重组合'],
                   有效=t['有效'], 强关联=t['强关联'], 缺分=t['缺分']) for k,t in sorted(sensitivity.items())]
    return dict(date=dates[-1], version=mapping.stem.removeprefix('taxonomy-'), stocks=stocks,
                taxonomy=labels, pairs=pairs, sensitivity=trials, history=list(summarize(counts)))


def render_board(data):
    template = (HERE/'concept-groups.html').read_text(encoding='utf-8-sig')
    if template.count('__GROUP_DATA__') != 1:
        raise ValueError('模板需要一个数据标记')
    payload = json.dumps(data, ensure_ascii=False, allow_nan=False, separators=(',', ':')).replace('<', r'\u003c')
    return template.replace('__GROUP_DATA__', payload)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--refresh', type=Path, default=HERE.parent/'snapshots/2026-12-16')
    parser.add_argument('--mapping', type=Path, default=DEFAULT_MAPPING)
    parser.add_argument('--output', type=Path, default=HERE.parent/'concept-review.html')
    args = parser.parse_args()
    data = build(args.refresh, args.mapping)
    output = args.output.resolve()
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=output.parent) as temp:
        draft = Path(temp)/output.name
        draft.write_text(render_board(data), encoding='utf-8')
        draft.replace(output)
    print(len(data['stocks']), len(data['pairs']), output)


if __name__ == '__main__':
    main()
