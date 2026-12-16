"""概念对的成分和行情复核。筛选条件仅生成复核线索，不改变概念归属。"""

from collections import defaultdict
from itertools import combinations
from math import fsum, isfinite, sqrt
from statistics import StatisticsError, correlation, fmean

from stock_concept_attribution import MIN_OTHER_MEMBERS, WINDOW, active_on


def _correlation(points, window):
    if len(points) * 5 < window * 4:
        return None
    try:
        value = correlation(*zip(*points))
    except StatisticsError:
        return None
    return max(-1.0, min(1.0, value)) if isfinite(value) else None


def _partial(points):
    """在同一组有效日上计算控制主板等权收益后的偏相关。"""
    raw = _correlation([(a, b) for a, b, _ in points], WINDOW)
    left = _correlation([(a, market) for a, _, market in points], WINDOW)
    right = _correlation([(b, market) for _, b, market in points], WINDOW)
    if None in (raw, left, right):
        return None
    scale = sqrt((1 - left ** 2) * (1 - right ** 2))
    if scale < 1e-12:
        return None
    return max(-1.0, min(1.0, (raw - left * right) / scale))


def _history(days, returns, weights, intervals):
    """按历史当日有效的成分及前一日流通市值重建交集，避免回套期末名单。"""
    for day in days:
        changes = returns[day]
        holdings = defaultdict(set)
        values = {}
        for stock, change in changes.items():
            weight = weights[day].get(stock)
            if weight is None:
                continue
            values[stock] = (weight, change * weight)
            for code, periods in intervals.get(stock, {}).items():
                if active_on(periods, day):
                    holdings[code].add(stock)
        yield day, fmean(changes.values()) if changes else None, holdings, values


def _series(a, b, history, aggregates):
    observations, exclusive = [], []
    for i, (day, market, holdings, values) in enumerate(history):
        left, right = aggregates[day].get(a), aggregates[day].get(b)
        if not left or not right or market is None:
            continue
        wa, ra, na = left
        wb, rb, nb = right
        if min(na, nb) < MIN_OTHER_MEMBERS or min(wa, wb) <= 0:
            continue
        observations.append((i, ra / wa, rb / wb, market))
        common = holdings[a] & holdings[b]
        if min(na, nb) - len(common) < MIN_OTHER_MEMBERS:
            continue
        shared_weight = fsum(values[s][0] for s in common)
        if min(wa, wb) <= shared_weight:
            continue
        shared_return = fsum(values[s][1] for s in common)
        exclusive.append(((ra - shared_return) / (wa - shared_weight),
                          (rb - shared_return) / (wb - shared_weight)))
    return observations, exclusive


def _review(same, overlap, jaccard, raw, short, exclusive):
    notes = []
    if jaccard is not None and jaccard >= 0.8 and raw is not None and raw >= 0.9:
        notes.append('核对近似重复定义')
    elif not same:
        notes.append('跨组高包含，核对父子或交叉关系' if overlap >= 0.8 else '跨组重合，核对归属')
    elif raw is not None and raw < 0.85:
        notes.append('同组联动偏弱，核对细分方向')
    if raw is None:
        notes.append('60日样本不足或零方差')
    elif raw >= 0.85 and short is not None and short < 0.75:
        notes.append('近20日分化')
    if exclusive is None:
        notes.append('剔除交集后数据不足或零方差')
    return '；'.join(notes) or '同组常规复核'


def audit(taxonomy, members, days, aggregates, returns, weights, intervals):
    """枚举同组、包含率≥80%或 Jaccard≥60% 的概念对。各窗口至少80%有效。"""
    days = list(days)[-WINDOW:]
    if len(days) != WINDOW or days != sorted(set(days)):
        raise ValueError('概念对复核需要连续提供最近60个递增且唯一的交易日')
    history = list(_history(days, returns, weights, intervals))
    rows = []
    for a, b in combinations(sorted(taxonomy), 2):
        left, right = taxonomy[a], taxonomy[b]
        same = bool(left['group']) and left['group'] == right['group']
        first, second = members.get(a, set()), members.get(b, set())
        na, nb = len(first), len(second)
        count = len(first & second)
        smaller, union = min(na, nb), na + nb - count
        overlap = count / smaller if smaller else None
        jaccard = count / union if union else None
        if not same and (overlap is None or (overlap < 0.8 and jaccard < 0.6)):
            continue
        points, exclusive = _series(a, b, history, aggregates)
        # 先截交易日窗口，再过滤缺报日，避免把窗口向前延长。
        correlations = {
            size: _correlation([(x, y) for i, x, y, _ in points if i >= WINDOW - size], size)
            for size in (60, 20, 5)
        }
        adjusted = _partial([(x, y, market) for _, x, y, market in points])
        distinct = _correlation(exclusive, WINDOW)
        row = {
            '代码A': a, '概念A': left['name'], '概念组A': left['group'],
            '代码B': b, '概念B': right['name'], '概念组B': right['group'],
            '同组': '是' if same else '否', 'A家数': na, 'B家数': nb, '共同家数': count,
            'A被B覆盖率': count / na if na else None, 'B被A覆盖率': count / nb if nb else None,
            '包含率': overlap, 'Jaccard': jaccard,
            **{f'{size}日相关': value for size, value in correlations.items()},
            '剔除市场后60日相关': adjusted, '剔除共同成员后60日相关': distinct,
            '60日有效天数': len(points), '剔除共同成员后有效天数': len(exclusive),
            '复核提示': _review(same, overlap, jaccard, correlations[60], correlations[20], distinct),
        }
        rows.append({k: round(v, 4) if isinstance(v, float) else v for k, v in row.items()})
    return rows
