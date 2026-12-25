"""Web 前端与 run_museum_demo.py 的本地桥接模块。

直接复用仓库根目录 run_museum_demo.py 的核心编排逻辑：
- STEPS（8 步标准编排）
- _build_prev（前序结果中转压缩策略）
- _has_audience（目标观众人群校验）
- _final_summary（最终大模型整合《主题展览策划与实施方案》）
- museum_demo_run.log 同步落盘

为 web_app/webserver.py 提供线程安全的异步任务管理接口，供前端实时轮询每步与每个 Partner 的状态。
"""

from __future__ import annotations

import importlib.util
import json
import os
import threading
import time
import urllib.error
import urllib.request
import uuid
from pathlib import Path
from typing import Any

# =============================================================================
# 动态加载仓库根目录的 run_museum_demo.py（零改动原脚本，单一数据源）
# =============================================================================

REPO_ROOT = Path(__file__).resolve().parents[2]
DEMO_SCRIPT_PATH = REPO_ROOT / "run_museum_demo.py"
LEADER_ENV_PATH = REPO_ROOT / "demo-leader" / ".env"
LEADER_LOG_PATH = REPO_ROOT / "demo-leader" / "logs" / "leader.log"
RUN_LOG_PATH = REPO_ROOT / "museum_demo_run.log"

_demo_mod: Any | None = None
_demo_lock = threading.Lock()


def _load_demo_module() -> Any:
    global _demo_mod
    with _demo_lock:
        if _demo_mod is not None:
            return _demo_mod
        if not DEMO_SCRIPT_PATH.is_file():
            raise FileNotFoundError(f"未找到 {DEMO_SCRIPT_PATH}")
        spec = importlib.util.spec_from_file_location("acps_run_museum_demo", str(DEMO_SCRIPT_PATH))
        if spec is None or spec.loader is None:
            raise RuntimeError("无法加载 run_museum_demo.py")
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        # 修正为绝对路径，避免受 webserver.py os.chdir(web_app) 影响
        mod.LEADER_LOG = str(LEADER_LOG_PATH)
        mod.RUN_LOG = str(RUN_LOG_PATH)
        _demo_mod = mod
        return mod


def _load_llm_config_abs() -> dict[str, str]:
    """从环境变量或 demo-leader/.env（绝对路径）读取 LLM 配置。"""
    cfg = {
        "api_key": os.environ.get("LEADER_LLM_DEFAULT_API_KEY", "").strip(),
        "base_url": os.environ.get("LEADER_LLM_DEFAULT_BASE_URL", "").strip(),
        "model": os.environ.get("LEADER_LLM_DEFAULT_MODEL", "").strip(),
    }
    if LEADER_ENV_PATH.is_file():
        try:
            with open(LEADER_ENV_PATH, "r", encoding="utf-8", errors="replace") as f:
                for line in f:
                    line = line.strip()
                    if not line or line.startswith("#") or "=" not in line:
                        continue
                    key, val = line.split("=", 1)
                    key = key.strip()
                    val = val.strip().strip('"').strip("'")
                    if key == "LEADER_LLM_DEFAULT_API_KEY" and not cfg["api_key"]:
                        cfg["api_key"] = val
                    elif key == "LEADER_LLM_DEFAULT_BASE_URL" and not cfg["base_url"]:
                        cfg["base_url"] = val
                    elif key == "LEADER_LLM_DEFAULT_MODEL" and not cfg["model"]:
                        cfg["model"] = val
        except OSError:
            pass
    return cfg


def _run_final_summary(need: str, full_text: str) -> str:
    """复用 run_museum_demo._final_summary，临时确保绝对路径配置可用。"""
    mod = _load_demo_module()
    orig_loader = mod._load_llm_config
    mod._load_llm_config = _load_llm_config_abs
    try:
        return mod._final_summary(need, full_text)
    finally:
        mod._load_llm_config = orig_loader


# =============================================================================
# 后台编排任务管理器
# =============================================================================

_JOBS: dict[str, dict[str, Any]] = {}
_JOBS_LOCK = threading.Lock()
_JOB_CANCELS: dict[str, threading.Event] = {}


def _api_request(api_base: str, method: str, path: str, payload: dict[str, Any] | None = None, timeout: int = 120):
    url = f"{api_base.rstrip('/')}/api/v1/{path.lstrip('/')}"
    body = json.dumps(payload, ensure_ascii=False).encode("utf-8") if payload is not None else None
    headers = {"Accept": "application/json"}
    if body is not None:
        headers["Content-Type"] = "application/json; charset=utf-8"
    req = urllib.request.Request(url, data=body, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        try:
            err_body = json.loads(exc.read().decode("utf-8"))
        except Exception:
            err_body = {"error": {"code": exc.code, "message": str(exc)}}
        return exc.code, err_body


def _cancel_leader_session(api_base: str, session_id: str | None) -> None:
    if not session_id:
        return
    try:
        _api_request(api_base, "POST", f"cancel/{session_id}", {"delete_session": False}, timeout=10)
    except Exception:
        pass


def get_bridge_status(api_base: str) -> dict[str, Any]:
    mod = _load_demo_module()
    llm_cfg = _load_llm_config_abs()
    leader_online = False
    try:
        req = urllib.request.Request(f"{api_base.rstrip('/')}/", headers={"Accept": "application/json"})
        with urllib.request.urlopen(req, timeout=2) as resp:
            leader_online = resp.status == 200
    except Exception:
        leader_online = False

    steps = [
        {
            "step": idx,
            "dimension": dim,
            "skill": skill,
            "partner": partner,
            "task": task,
        }
        for idx, (dim, skill, partner, task) in enumerate(mod.STEPS, start=1)
    ]
    return {
        "available": True,
        "bridge": "run_museum_demo.py",
        "leaderApi": api_base,
        "leaderOnline": leader_online,
        "hasLlmSummary": bool(llm_cfg.get("api_key") and llm_cfg.get("base_url")),
        "logFile": str(RUN_LOG_PATH.name),
        "totalSteps": len(steps),
        "steps": steps,
    }


def start_curation_job(
    *,
    api_base: str,
    need: str,
    mode: str = "direct_rpc",
    start_step: int = 1,
    end_step: int | None = None,
    existing_relays: dict[str, str] | None = None,
    step_task_override: str | None = None,
    run_final_summary: bool = True,
    allow_default_audience: bool = False,
) -> dict[str, Any]:
    mod = _load_demo_module()
    clean_need = mod._clean((need or "").strip())
    if not clean_need:
        clean_need = mod.DEFAULT_QUERY

    # 复刻 run_museum_demo.py 的目标观众人群校验：未写明时交由前端优雅追问，不阻塞终端 input()
    if start_step == 1 and not allow_default_audience and not mod._has_audience(clean_need):
        return {
            "status": "awaiting_audience",
            "need": clean_need,
            "message": "馆方需求中未写明目标观众人群，请补充目标观众（如：年轻游客 / 大学生 / 亲子家庭 / 历史爱好者 / 综合公众）。",
        }

    total = len(mod.STEPS)
    s_start = max(1, min(int(start_step or 1), total))
    s_end = max(s_start, min(int(end_step or total), total))
    job_id = "job_" + uuid.uuid4().hex[:12]

    # 整理已有前序结果
    normalized_relays: dict[int, str] = {}
    if isinstance(existing_relays, dict):
        for k, v in existing_relays.items():
            try:
                num = int(k)
                if 1 <= num <= total and isinstance(v, str) and v.strip():
                    normalized_relays[num] = v.strip()
            except (ValueError, TypeError):
                continue

    now = time.time()
    job_state: dict[str, Any] = {
        "jobId": job_id,
        "status": "running",
        "need": clean_need,
        "mode": mode or "direct_rpc",
        "startStep": s_start,
        "endStep": s_end,
        "totalSteps": total,
        "currentStep": s_start,
        "currentSessionId": None,
        "currentTaskId": None,
        "currentPartnerTasks": {},
        "phase": f"正在启动第 {s_start}/{total} 步编排",
        "startedAt": now,
        "updatedAt": now,
        "elapsedSec": 0,
        "steps": {},
        "finalPlan": "",
        "logFile": str(RUN_LOG_PATH.name),
        "error": None,
    }

    cancel_event = threading.Event()
    with _JOBS_LOCK:
        _JOBS[job_id] = job_state
        _JOB_CANCELS[job_id] = cancel_event

    worker = threading.Thread(
        target=_execute_job_worker,
        args=(
            job_id,
            api_base,
            clean_need,
            mode or "direct_rpc",
            s_start,
            s_end,
            normalized_relays,
            (step_task_override or "").strip(),
            bool(run_final_summary),
            cancel_event,
        ),
        daemon=True,
        name=f"museum-bridge-{job_id}",
    )
    worker.start()

    return get_job_snapshot(job_id)


def get_job_snapshot(job_id: str) -> dict[str, Any] | None:
    with _JOBS_LOCK:
        job = _JOBS.get(job_id)
        if not job:
            return None
        snap = json.loads(json.dumps(job, ensure_ascii=False))
        if snap["status"] in ("running", "summarizing"):
            snap["elapsedSec"] = max(0, int(time.time() - snap["startedAt"]))
        return snap


def cancel_job(job_id: str, api_base: str) -> dict[str, Any] | None:
    with _JOBS_LOCK:
        job = _JOBS.get(job_id)
        ev = _JOB_CANCELS.get(job_id)
        if not job:
            return None
        session_id = job.get("currentSessionId")
        if ev:
            ev.set()
        if job["status"] in ("running", "summarizing"):
            job["status"] = "cancelled"
            job["phase"] = "用户已取消任务"
            job["updatedAt"] = time.time()
            job["elapsedSec"] = max(0, int(job["updatedAt"] - job["startedAt"]))

    if session_id:
        threading.Thread(
            target=_cancel_leader_session,
            args=(api_base, session_id),
            daemon=True,
        ).start()
    return get_job_snapshot(job_id)


def summarize_relays(need: str, relays_map: dict[str, str]) -> dict[str, Any]:
    """单独触发 run_museum_demo._final_summary 生成《主题展览策划与实施方案》。"""
    mod = _load_demo_module()
    ordered = []
    for k in sorted((int(x) for x in relays_map.keys() if str(x).isdigit())):
        text = str(relays_map.get(str(k)) or relays_map.get(k) or "").strip()
        if text:
            ordered.append(text if text.startswith("###") else f"### 第 {k} 步 / 共 {len(mod.STEPS)} 步\n{text}")
    full = "\n\n".join(ordered)
    if not full:
        return {"finalPlan": "", "error": "尚无可供整合的步骤产出"}
    plan = _run_final_summary(need or mod.DEFAULT_QUERY, full)
    return {"finalPlan": plan, "error": None}


def generate_hot_topic_report(user_query: str) -> dict[str, Any]:
    """隐式前置步骤：为推文创作场景生成面向馆方用户的《热点洞察报告》，再衔接后续并行检索。"""
    clean_query = (user_query or "").strip()
    if not clean_query:
        return {"error": "请输入推文需求"}

    cfg = _load_llm_config_abs()
    if not cfg.get("api_key") or not cfg.get("base_url"):
        return {
            "topic": clean_query[:12],
            "keywords": [],
            "report": f"## 热点选题洞察\n\n- **馆方需求**：{clean_query}\n- **说明**：未检测到本地 LLM 配置，将直接交由 ACPs Leader 并行检索文物与文创。",
            "relayBrief": clean_query,
            "elapsedSec": 1,
            "model": "fallback",
        }

    start_ts = time.time()
    url = cfg["base_url"].rstrip("/") + "/chat/completions"
    system_prompt = (
        "你是博物馆【运营与观众宣传 Agent】的「热点洞察分析器」。"
        "请根据馆方的公众号推文需求，先产出一份简洁、专业、直接面向馆方编辑阅读的《观众热点与选题洞察报告》（Markdown 格式），"
        "作为后续并行调度「藏品管理 Agent」与「文创开发 Agent」的前置选题依据。\n\n"
        "严格要求：\n"
        "1. 禁止编造具体的馆藏文物编号、价格或具体在售商品名（这些由后续专业 Agent 查询）；\n"
        "2. 篇幅精炼（约 220～360 字），结构严格包含以下 4 个小节：\n"
        "   - `### 选题定位`（一句话提炼推文核心主题与情感切入点）\n"
        "   - `### 受众兴趣洞察`（2～3 条要点，分析目标读者近期关注点与阅读偏好）\n"
        "   - `### 推荐检索关键词`（列出 4～6 个中文关键词，用 ` · ` 分隔）\n"
        "   - `### 文物与文创选品建议`（2 条具体方向，指导后续藏品与文创筛选风格）\n"
        "3. 文末附一行极简说明：`> 注：本洞察报告由运营助手基于馆方需求与观众趋势生成，将自动传递至藏品管理与文创开发智能体。`"
    )
    body = {
        "model": cfg["model"],
        "messages": [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": f"馆方公众号推文需求：{clean_query}"},
        ],
        "temperature": 0.65,
        "stream": False,
    }
    req = urllib.request.Request(
        url,
        data=json.dumps(body, ensure_ascii=False).encode("utf-8"),
        headers={
            "Content-Type": "application/json; charset=utf-8",
            "Authorization": f"Bearer {cfg['api_key']}",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=60) as resp:
            r = json.loads(resp.read().decode("utf-8"))
        report = (r["choices"][0]["message"]["content"] or "").strip()
    except Exception as exc:
        return {"error": f"热点洞察生成失败：{exc}"}

    # 抽取关键词供前端标签展示和下步中转
    keywords: list[str] = []
    lines = [ln.strip() for ln in report.splitlines() if ln.strip()]
    for i, ln in enumerate(lines):
        if "关键词" in ln and i + 1 < len(lines):
            kw_line = lines[i + 1].lstrip("-*• ").strip()
            parts = [p.strip(" `「」\"'、,，") for p in kw_line.replace("、", "·").replace("，", "·").replace(",", "·").split("·")]
            keywords = [p for p in parts if 1 <= len(p) <= 16][:6]
            break

    elapsed = max(1, round(time.time() - start_ts))
    relay_brief = f"前置热点洞察关键词：[{'、'.join(keywords)}]" if keywords else ""
    return {
        "topic": clean_query[:14],
        "keywords": keywords,
        "report": report,
        "relayBrief": relay_brief,
        "elapsedSec": elapsed,
        "model": cfg["model"],
        "error": None,
    }


def _update_job(job_id: str, **fields: Any) -> None:
    with _JOBS_LOCK:
        job = _JOBS.get(job_id)
        if not job:
            return
        job.update(fields)
        job["updatedAt"] = time.time()
        job["elapsedSec"] = max(0, int(job["updatedAt"] - job["startedAt"]))


def _execute_job_worker(
    job_id: str,
    api_base: str,
    need: str,
    mode: str,
    start_step: int,
    end_step: int,
    relay_map: dict[int, str],
    step_task_override: str,
    run_final_summary: bool,
    cancel_event: threading.Event,
) -> None:
    mod = _load_demo_module()
    total = len(mod.STEPS)

    try:
        if start_step == 1:
            mod.log("#" * 72)
            mod.log(f"[WebBridge {job_id}] 馆方办展需求：{need}")
            mod.log("#" * 72)

        for idx in range(start_step, end_step + 1):
            if cancel_event.is_set():
                return

            dimension, skill, partner, default_task = mod.STEPS[idx - 1]
            task_text = (
                f"{default_task}\n补充细化要求：{step_task_override}"
                if (step_task_override and start_step == end_step)
                else default_task
            )
            step_label = f"第 {idx} 步 / 共 {total} 步"

            # 复用 run_museum_demo._build_prev 构造前序上下文
            ordered_prev = [relay_map[k] for k in sorted(relay_map.keys()) if k < idx]
            prev_block = mod._build_prev(ordered_prev)

            query = (
                f"【单步编排指令】\n"
                f"step_number = {idx}\n"
                f"total_steps = {total}\n"
                f"step_dimension = {dimension}\n"
                f"step_skill = {skill}\n"
                f"step_task = {task_text}\n"
                f"{'=' * 60}\n"
                f"【馆方原始需求】\n{need}\n"
                f"{'=' * 60}\n"
                f"【前序结果（经策展 Leader 中转）】\n{prev_block}\n"
                f"{'=' * 60}\n"
                f"请只执行本步 step_task，产出结果后交回策展 Leader。"
            )

            step_start = time.time()
            with _JOBS_LOCK:
                job = _JOBS[job_id]
                job["currentStep"] = idx
                job["currentPartnerTasks"] = {}
                job["phase"] = f"第 {idx}/{total} 步 · LLM 编排与派发（{partner}）"
                job["steps"][str(idx)] = {
                    "step": idx,
                    "dimension": dimension,
                    "skill": skill,
                    "partner": partner,
                    "task": task_text,
                    "status": "running",
                    "text": "",
                }

            mod.log("=" * 72)
            mod.log(f"[WebBridge {job_id}] ▶ {step_label} · 策展 Leader → {partner}（{skill}）")
            mod.log(f"提交诉求：\n{query}\n")

            st, sub = _api_request(
                api_base,
                "POST",
                "submit",
                {
                    "query": query,
                    "mode": mode,
                    "clientRequestId": f"bridge_{job_id}_{idx}_{uuid.uuid4().hex[:6]}",
                },
            )
            if st != 200 or not (sub.get("result") or {}).get("sessionId"):
                err_msg = json.dumps(sub, ensure_ascii=False)
                mod.log(f"  ✗ 提交失败：{err_msg}")
                with _JOBS_LOCK:
                    _JOBS[job_id]["steps"][str(idx)]["status"] = "failed"
                    _JOBS[job_id]["steps"][str(idx)]["text"] = f"提交失败：{err_msg}"
                _update_job(job_id, status="failed", error=f"第 {idx} 步提交失败：{err_msg}")
                return

            session_id = sub["result"]["sessionId"]
            task_id = sub["result"].get("activeTaskId")
            _update_job(
                job_id,
                currentSessionId=session_id,
                currentTaskId=task_id,
                phase=f"第 {idx}/{total} 步 · 调用 {partner}",
            )

            deadline = time.time() + 300
            final_text = ""
            result_type = "final"
            last_partner_tasks: dict[str, Any] = {}
            expert_scenario = "museum_curation"

            while time.time() < deadline:
                if cancel_event.is_set():
                    _cancel_leader_session(api_base, session_id)
                    return

                time.sleep(1.5)
                rst, rbody = _api_request(api_base, "GET", f"result/{session_id}", timeout=60)
                if rst != 200:
                    continue
                res = rbody.get("result") or {}
                if (res.get("expertScenario") or {}).get("id"):
                    expert_scenario = res["expertScenario"]["id"]
                active_task = res.get("activeTask") or {}
                partner_tasks = active_task.get("partnerTasks") or {}
                if partner_tasks:
                    last_partner_tasks = partner_tasks

                # 更新实时 Partner 状态，供前端画布流光同步
                active_names = [
                    pt.get("partnerName") or aic[-10:]
                    for aic, pt in partner_tasks.items()
                    if str(pt.get("state") or "").lower() in ("accepted", "working", "awaiting-completion", "submitted")
                ]
                ext_status = str(active_task.get("externalStatus") or "").lower()
                phase_txt = (
                    f"第 {idx}/{total} 步 · 调用 {' + '.join(active_names)}"
                    if active_names
                    else (f"第 {idx}/{total} 步 · 策展 Leader 整合本步成果" if ext_status == "running" else f"第 {idx}/{total} 步 · 等待 {partner}")
                )
                _update_job(job_id, currentPartnerTasks=partner_tasks, phase=phase_txt)

                user_result = res.get("userResult") or {}
                ur_type = user_result.get("type")
                if ur_type in ("final", "clarification", "error"):
                    result_type = ur_type
                    texts = [
                        it.get("text") or it.get("content") or ""
                        for it in (user_result.get("dataItems") or [])
                        if it.get("text") or it.get("content")
                    ]
                    final_text = "\n\n".join(texts).strip()
                    break

            elapsed_step = max(1, round(time.time() - step_start))
            partner_vals = list(last_partner_tasks.values())
            all_rejected_or_failed = bool(partner_vals) and all(
                str(p.get("state") or "").lower() in ("rejected", "failed", "canceled")
                for p in partner_vals
            )
            step_is_err = (result_type == "error") or all_rejected_or_failed or (not final_text)

            partner_names = "、".join(
                p.get("partnerName") or aic[-10:] for aic, p in last_partner_tasks.items()
            ) or partner
            partner_aics = ", ".join(
                (f"…{aic[-20:]}" if len(aic) > 26 else aic) for aic in last_partner_tasks.keys()
            )
            raw_partner_lines = []
            for aic, pt in last_partner_tasks.items():
                block = [
                    f"【{pt.get('partnerName') or aic}】",
                    f"AIC: {pt.get('partnerAic') or aic}",
                    f"AIP Task: {pt.get('aipTaskId') or '—'}",
                    f"状态: {pt.get('state') or '—'}",
                ]
                if pt.get("subQuery"):
                    block.append(f"下发指令:\n{pt['subQuery']}")
                raw_partner_lines.append("\n".join(block))

            mod.log(f"本轮完整结果（{elapsed_step}s）：\n{final_text or '（空）'}\n")

            if final_text and not step_is_err:
                relay_map[idx] = f"### {step_label}\n{final_text}"

            with _JOBS_LOCK:
                _JOBS[job_id]["steps"][str(idx)] = {
                    "step": idx,
                    "dimension": dimension,
                    "skill": skill,
                    "partner": partner,
                    "task": task_text,
                    "status": "error" if step_is_err else "completed",
                    "resultType": "error" if step_is_err else result_type,
                    "text": final_text or "本步未获取到有效结果。",
                    "sessionId": session_id,
                    "activeTaskId": task_id,
                    "partnerNames": partner_names,
                    "partnerAics": partner_aics,
                    "scenario": expert_scenario,
                    "elapsedSec": elapsed_step,
                    "rawPartnerText": "\n\n====================\n\n".join(raw_partner_lines),
                }
                _JOBS[job_id]["updatedAt"] = time.time()

        if cancel_event.is_set():
            return

        # 全部 8 步就绪后，复用 run_museum_demo._final_summary 生成连贯《主题展览策划与实施方案》
        final_plan = ""
        if run_final_summary and end_step >= total and len(relay_map) >= 1:
            _update_job(
                job_id,
                status="summarizing",
                currentPartnerTasks={},
                phase="策展助手正在整合生成《主题展览策划与实施方案》…",
            )
            full_text = "\n\n".join(relay_map[k] for k in sorted(relay_map.keys()))
            mod.log("\n\n" + "=" * 72)
            mod.log(f"[WebBridge {job_id}] 8 步原始产出（累积汇总）")
            mod.log("=" * 72)
            mod.log(full_text)

            final_plan = _run_final_summary(need, full_text)

            mod.log("\n\n" + "=" * 72)
            mod.log(f"[WebBridge {job_id}] 策展整合《主题展览策划与实施方案》")
            mod.log("=" * 72)
            mod.log(final_plan)

        if cancel_event.is_set():
            return

        _update_job(
            job_id,
            status="completed",
            currentPartnerTasks={},
            finalPlan=final_plan,
            phase="全部步骤与策展全案整合已完成" if final_plan else f"第 {start_step}～{end_step} 步已完成",
        )
    except Exception as exc:
        mod.log(f"[WebBridge {job_id}] ✗ 执行异常：{exc}")
        _update_job(job_id, status="failed", error=str(exc), phase="执行发生异常")
