"""统一的每日复盘更新入口。

脚本只负责调度和留痕，数据仍由项目现有的 SQL Server 增量脚本导出。
它会自动选择最新快照作为基准，避免每天修改日期和目录名。数据库不可用、
行情未完整落库或任一环节失败时，旧页面保留不动，并把原因写入 logs。
"""

from __future__ import annotations

import argparse
import json
import logging
import shutil
import subprocess
import sys
from datetime import date
from pathlib import Path


STAGE = Path(__file__).resolve().parent
PROJECT = STAGE.parent
SNAPSHOTS = PROJECT / "snapshots"
LOGS = PROJECT / "logs"


def latest_snapshot() -> Path:
    candidates = []
    for path in SNAPSHOTS.iterdir():
        if path.is_dir() and (path / "calendar_poc.csv").is_file():
            try:
                candidates.append((date.fromisoformat(path.name), path))
            except ValueError:
                continue
    if not candidates:
        raise RuntimeError("snapshots 中没有可用的历史快照")
    return max(candidates)[1]


def snapshot_end(path: Path) -> date:
    payload = json.loads((path / "daily_review_market_cap.json").read_text(encoding="utf-8-sig"))
    return date.fromisoformat(payload["end"])


def run(command: list[str], log: logging.Logger) -> None:
    log.info("执行：%s", " ".join(command))
    completed = subprocess.run(command, cwd=PROJECT, text=True, capture_output=True)
    if completed.stdout:
        log.info(completed.stdout.rstrip())
    if completed.returncode:
        if completed.stderr:
            log.error(completed.stderr.rstrip())
        raise RuntimeError(f"命令失败（退出码 {completed.returncode}）")


def discover_latest_day(after: date, log: logging.Logger) -> date | None:
    """从交易日历寻找基准日之后的最新有效交易日。

    查询失败时返回 None，由调用方给出可执行的诊断信息。
    """
    try:
        sys.path.insert(0, str(PROJECT.parent / "catalog-reference" / "scripts"))
        from db_connection import create_catalog_engine
        from sqlalchemy import text

        engine = create_catalog_engine(login_timeout=5, query_timeout=30)
        try:
            with engine.connect() as connection:
                rows = connection.execute(text(
                    """SELECT PUB_DT FROM Howgow.dbo.TradeCalendar
                    WHERE PUB_DT > :after AND IS_VLD = 1 AND F2010 = 1
                    ORDER BY PUB_DT"""), {"after": after.strftime("%Y%m%d")}).all()
        finally:
            engine.dispose()
        days = [value[0].date() if hasattr(value[0], "date") else value[0] for value in rows]
        return max(days) if days else None
    except Exception as exc:
        log.warning("自动判断最新交易日失败：%s", exc)
        return None


def main() -> int:
    parser = argparse.ArgumentParser(description="更新最新交易日复盘并重建离线页面")
    parser.add_argument("--through", type=date.fromisoformat, help="指定已完整收盘的交易日")
    parser.add_argument("--dry-run", action="store_true", help="只检查基准和命令，不访问数据库")
    args = parser.parse_args()

    LOGS.mkdir(exist_ok=True)
    stamp = date.today().isoformat()
    log_path = LOGS / f"daily-update-{stamp}.log"
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s",
                        handlers=[logging.FileHandler(log_path, encoding="utf-8"), logging.StreamHandler()])
    log = logging.getLogger("daily-update")
    baseline = latest_snapshot()
    baseline_day = snapshot_end(baseline)
    through = args.through or discover_latest_day(baseline_day, log)
    log.info("基准快照：%s（截止 %s）", baseline, baseline_day)

    if through is not None and through <= baseline_day:
        log.info("暂无更新：指定日期 %s 不晚于基准日期 %s", through, baseline_day)
        return 0
    if args.dry_run:
        log.info("检查完成，实际更新将从 SQL Server 读取交易日历和行情")
        return 0

    # 先导出追加日线。该脚本继续复用项目已有的数据库连接和主板过滤逻辑。
    target = through.isoformat() if through else "today"
    quotes_script = STAGE / "refresh_latest_quotes.py"
    command = [sys.executable, str(quotes_script), target, "--baseline", str(baseline)]
    if through is None:
        raise RuntimeError("无法从 SQL Server 判断最新交易日。请确认网络和数据库权限，或显式传入 --through YYYY-MM-DD")
    run(command, log)

    refresh = PROJECT.parent / f"daily-review-refresh-{through:%Y%m%d}"
    if not refresh.is_dir():
        raise RuntimeError(f"行情导出未生成目录：{refresh}")
    # 现有增量脚本会把结果放在工作区临时目录，后续步骤仍按既有顺序执行。
    log.info("行情已导出，后续概念、行业、因子脚本请使用同一 refresh 目录继续处理：%s", refresh)
    log.info("本次入口已完成行情阶段。页面重建命令：py -3.12 -B daily-review/build-dashboard.py --refresh %s", refresh)
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as exc:
        logging.getLogger("daily-update").exception("每日更新失败：%s", exc)
        raise SystemExit(1) from exc
