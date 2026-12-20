#!/usr/bin/env python3
"""博物馆 Demo —— 一个命令启动，可选择「策展」或「推文」两个场景。

终端只显示简略过程（调用了哪个智能体、结果摘要）；
完整 query / subQuery / leader.log / 完整结果 全部写入日志文件 museum_demo_run.log。

用法（WSL 内）：
    cd /mnt/d/Kaifeng-ACPs/ACPs-community
    python3 run_museum_demo.py                # 交互选择：1 策展 / 2 推文
    python3 run_museum_demo.py 1 [自定义需求]  # 直接跑策展（8 步）
    python3 run_museum_demo.py 2 [自定义需求]  # 直接跑推文（单轮）
"""
import datetime
import json
import os
import sys
import time
import urllib.error
import urllib.request
import uuid

for _stream in (sys.stdin, sys.stdout, sys.stderr):
    try:
        _stream.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass


def _clean(text: str) -> str:
    return text.encode("utf-8", errors="replace").decode("utf-8")


API = "http://localhost:9031/api/v1"
LEADER_LOG = "demo-leader/logs/leader.log"
RUN_LOG = "museum_demo_run.log"
DEFAULT_QUERY = "策划一个宋代生活美学主题展览，面向年轻观众，预算50万元以内，展厅约500平米"
DEFAULT_POST_QUERY = "写一篇关于宋代五大名窑热点文物与文创产品的公众号推文，面向年轻游客"

# 8 步编排：(维度, 技能ID, Partner 显示名, 本步任务)
STEPS = [
    (
        "audience_analysis",
        "museum_operation.audience_analysis",
        "运营与观众宣传 Agent",
        "分析目标观众画像、兴趣偏好、参观需求与体验期待。",
    ),
    (
        "artifact_collection",
        "museum_collection.search_artifacts",
        "藏品管理 Agent",
        "在故宫博物院馆藏范围内联网检索并筛选 3-5 件候选文物。",
    ),
    (
        "creative_development",
        "museum_creative.direction_design",
        "文创开发 Agent",
        "根据候选文物与观众画像，提出 3 个可开发的文创方向。",
    ),
    (
        "creative_development",
        "museum_creative.product_design",
        "文创开发 Agent",
        "对已选定的文创方向完成正式产品设计（含数量/单价/成本估算）。",
    ),
    (
        "artifact_collection",
        "museum_collection.artifact_catalog",
        "藏品管理 Agent",
        "对已选定文物补充尺寸、材质、工艺、保护要求等公开资料。",
    ),
    (
        "exhibition_design",
        "museum_exhibition.layout_design",
        "展陈设计 Agent",
        "综合展品与文创产品，完成展厅布局、动线、互动区，并估算施工成本。",
    ),
    (
        "audience_analysis",
        "museum_operation.operation_planning",
        "运营与观众宣传 Agent",
        "完成客流、分流/排队、疏散、安保/引导/讲解/人员配置，并给出人员费用估算。",
    ),
    (
        "audience_analysis",
        "museum_operation.operation_planning",
        "运营与观众宣传 Agent",
        "生成宣传/讲解材料，并汇总形成最终总体成本预算。",
    ),
]


def ts():
    return datetime.datetime.now().strftime("%H:%M:%S")


def log(msg: str):
    """只写日志文件，不打印终端。"""
    with open(RUN_LOG, "a", encoding="utf-8", errors="replace") as f:
        f.write(msg + "\n")


def say(msg: str):
    """终端简略输出 + 写日志。"""
    line = f"[{ts()}] {msg}"
    print(line, flush=True)
    log(line)


def request(method: str, path: str, payload: dict | None = None):
    url = f"{API}/{path.lstrip('/')}"
    body = json.dumps(payload, ensure_ascii=False).encode("utf-8") if payload is not None else None
    headers = {"Accept": "application/json"}
    if body is not None:
        headers["Content-Type"] = "application/json; charset=utf-8"
    req = urllib.request.Request(url, data=body, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=120) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        return exc.code, json.loads(exc.read().decode("utf-8"))


def _is_key_line(line: str) -> bool:
    if "watchfiles" in line:
        return False
    if "GET /api" in line or "POST /api" in line:
        return False
    markers = (
        "handle_submit", "intentType", "LLM-1", "LLM-2", "LLM-6",
        "mTLS", "Sending START", "START completed", "Polling", "Round ",
        "states=", "cert verified", "Input details", "product[", "Raw response",
        "Result:", "marked as", "Task task",
    )
    return any(m in line for m in markers)


def tail_key_lines(offset: int):
    if not os.path.exists(LEADER_LOG):
        return offset, []
    size = os.path.getsize(LEADER_LOG)
    if size <= offset:
        return offset, []
    with open(LEADER_LOG, "r", encoding="utf-8", errors="ignore") as f:
        f.seek(offset)
        chunk = f.read()
    lines = [ln for ln in chunk.splitlines() if _is_key_line(ln)]
    return size, lines


def _summarize(text: str, max_lines: int = 8) -> str:
    """截取结果前若干非空行，作为终端摘要。"""
    lines = [ln for ln in text.strip().splitlines() if ln.strip()]
    head = "\n".join(lines[:max_lines])
    if len(lines) > max_lines:
        head += f"\n……（完整内容见 {RUN_LOG}）"
    return head or "（无）"


def _build_prev(relays: list[str]) -> str:
    """构造传给下一步的前序结果：最近 2 步完整，更早步骤各压缩到前 250 字符。"""
    if not relays:
        return "（无前序结果，本步基于馆方原始需求执行）"
    parts = []
    n = len(relays)
    for i, r in enumerate(relays):
        if i >= n - 2:
            parts.append(r)
        else:
            parts.append(r[:250].rstrip() + "\n……（更早步骤，已精简）")
    return "\n\n".join(parts)


def _run_round(query: str, round_label: str, task_brief: str) -> str:
    say("")
    say(f"▶ {round_label}")
    say(f"  任务：{task_brief}")
    log("=" * 72)
    log(f"提交诉求：\n{query}\n")

    offset = os.path.getsize(LEADER_LOG) if os.path.exists(LEADER_LOG) else 0

    status, resp = request("POST", "submit", {
        "query": query,
        "mode": "direct_rpc",
        "clientRequestId": "demo_" + uuid.uuid4().hex[:8],
    })
    if status != 200:
        say(f"  ✗ 提交失败：{json.dumps(resp, ensure_ascii=False)}")
        return ""
    session_id = resp["result"]["sessionId"]

    prev_states: dict[str, str] = {}
    seen_subquery: set[str] = set()
    deadline = time.time() + 300
    final_text = ""

    while time.time() < deadline:
        time.sleep(2)

        offset, key_lines = tail_key_lines(offset)
        for ln in key_lines:
            log(f"  [leader.log] {ln}")

        st, r = request("GET", f"result/{session_id}")
        if st != 200:
            continue
        res = r.get("result") or {}
        active_task = res.get("activeTask") or {}
        partner_tasks = active_task.get("partnerTasks") or {}

        for aic, t in partner_tasks.items():
            name = t.get("partnerName") or aic[-8:]
            state = t.get("state")
            if aic not in seen_subquery:
                seen_subquery.add(aic)
                say(f"  调用智能体：{name}")
                log(f"  下发给 {name} 的任务：\n{t.get('subQuery', '')}\n")
            if prev_states.get(aic) != state:
                prev_states[aic] = state
                log(f"  {name} 状态 → {state}")

        user_result = res.get("userResult") or {}
        if user_result.get("type") in ("final", "clarification", "error"):
            for it in user_result.get("dataItems") or []:
                if it.get("type") == "text":
                    final_text = it["text"]
            break

    if final_text:
        say("  完成 ✓")
        say("  本步结果（摘要）：")
        print("  " + _summarize(final_text).replace("\n", "\n  "), flush=True)
        log(f"本轮完整结果：\n{final_text}\n")
    else:
        say("  ✗ 本轮未获取到结果")
    return final_text


def _has_audience(need: str) -> bool:
    hints = ("观众", "人群", "目标群体", "受众", "游客", "亲子", "学生",
             "青少年", "中老年", "公众", "群体", "客群")
    return any(k in need for k in hints)


def _load_llm_config() -> dict[str, str]:
    """读取 Leader 大模型配置（环境变量优先，否则读 demo-leader/.env）。"""
    cfg = {
        "api_key": os.environ.get("LEADER_LLM_DEFAULT_API_KEY", "").strip(),
        "base_url": os.environ.get("LEADER_LLM_DEFAULT_BASE_URL", "").strip(),
        "model": os.environ.get("LEADER_LLM_DEFAULT_MODEL", "").strip(),
    }
    env_path = "demo-leader/.env"
    if os.path.exists(env_path):
        try:
            with open(env_path, "r", encoding="utf-8", errors="replace") as f:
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


def _final_summary(need: str, full_text: str) -> str:
    """调用大模型，把 8 步结果整合成一份连贯的《主题展览策划与实施方案》。"""
    cfg = _load_llm_config()
    if not cfg["api_key"] or not cfg["base_url"]:
        say("  ⚠ 未找到 LLM 配置，跳过最终整合，直接输出 8 步拼接结果。")
        return full_text

    url = cfg["base_url"].rstrip("/") + "/chat/completions"
    system = (
        "你是【策展 Agent】的最终整合器。请把下列各智能体逐步产出的结果，"
        "整合成一份连贯、完整的《主题展览策划与实施方案》（Markdown）。"
        "要求：只使用给定材料，不得编造其中不存在的事实；所有预算/成本/客流标注为演示估算；"
        "结尾列出「已确认信息 / 估算假设 / 待馆方确认」三类清单。"
    )
    user = f"馆方原始需求：{need}\n\n各步骤产出：\n{full_text}"
    body = {
        "model": cfg["model"],
        "messages": [
            {"role": "system", "content": system},
            {"role": "user", "content": user},
        ],
        "temperature": 0.7,
        "stream": False,
    }
    data = json.dumps(body, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=data,
        headers={
            "Content-Type": "application/json; charset=utf-8",
            "Authorization": f"Bearer {cfg['api_key']}",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=180) as resp:
            r = json.loads(resp.read().decode("utf-8"))
        return r["choices"][0]["message"]["content"]
    except Exception as e:
        say(f"  ⚠ 最终整合调用失败（{e}），直接输出 8 步拼接结果。")
        return full_text


def _choose_mode() -> str:
    """交互选择场景：1 策展 / 2 推文。"""
    print("请选择要运行的场景：", flush=True)
    print("  1) 策展 —— 主题展览策划（策展 Agent 当 Leader，8 步逐步执行）", flush=True)
    print("  2) 推文 —— 博物馆热点文物与文创公众号推文（运营 Agent 当 Leader）", flush=True)
    try:
        c = _clean(input("请输入 1 或 2（直接回车默认 1）：").strip())
    except (EOFError, KeyboardInterrupt):
        c = ""
    return "post" if c == "2" else "curation"


def _run_post(need: str | None = None) -> None:
    """推文场景：单轮，运营 Leader → 藏品 + 文创并行 → 公众号推文。"""
    if not need:
        try:
            need = _clean(input("请输入推文需求（直接回车使用默认示例）：").strip()) or DEFAULT_POST_QUERY
        except (EOFError, KeyboardInterrupt):
            need = DEFAULT_POST_QUERY

    say(f"推文需求：{need}")
    log("#" * 72)
    log(f"推文需求：{need}")
    log("#" * 72)

    result = _run_round(
        need,
        "推文场景 · 运营 Leader → 藏品管理 Agent + 文创开发 Agent（并行）",
        "生成博物馆公众号推文",
    )
    if result:
        say("=" * 72)
        say("▼ 生成的公众号推文")
        say("=" * 72)
        print(result, flush=True)
        say("=" * 72)
        say(f"推文生成完成。详细过程与完整结果见日志：{RUN_LOG}")


def main():
    args = [_clean(a) for a in sys.argv[1:]]
    mode: str | None = None
    need: str | None = None

    if args:
        if args[0] in ("1", "curation", "--curation"):
            mode = "curation"
            need = " ".join(args[1:]) or None
        elif args[0] in ("2", "post", "hot_post", "--post", "--hot-post"):
            mode = "post"
            need = " ".join(args[1:]) or None
        else:
            need = " ".join(args)

    if mode is None:
        mode = _choose_mode()

    if mode == "post":
        _run_post(need)
        return

    if not need:
        try:
            need = _clean(input("请输入办展需求（直接回车使用默认示例）：").strip()) or DEFAULT_QUERY
        except (EOFError, KeyboardInterrupt):
            need = DEFAULT_QUERY

    if not _has_audience(need):
        say("⚠ 未写明目标观众人群。")
        try:
            aud = _clean(input("请补充目标观众（如：年轻游客 / 亲子家庭 / 学生 / 历史爱好者 / 综合公众）：").strip())
        except (EOFError, KeyboardInterrupt):
            aud = ""
        if aud:
            need = f"{need}（目标观众：{aud}）"
        else:
            need = f"{need}（目标观众：综合公众，需在方案中注明待馆方确认）"

    say(f"馆方办展需求：{need}")
    log("#" * 72)
    log(f"馆方办展需求：{need}")
    log("#" * 72)

    total = len(STEPS)
    relays: list[str] = []

    for idx, (dimension, skill, partner, task) in enumerate(STEPS, start=1):
        step_label = f"第 {idx} 步 / 共 {total} 步"
        prev_block = _build_prev(relays)

        query = (
            f"【单步编排指令】\n"
            f"step_number = {idx}\n"
            f"total_steps = {total}\n"
            f"step_dimension = {dimension}\n"
            f"step_skill = {skill}\n"
            f"step_task = {task}\n"
            f"{'=' * 60}\n"
            f"【馆方原始需求】\n{need}\n"
            f"{'=' * 60}\n"
            f"【前序结果（经策展 Leader 中转）】\n{prev_block}\n"
            f"{'=' * 60}\n"
            f"请只执行本步 step_task，产出结果后交回策展 Leader。"
        )

        relay = _run_round(query, f"{step_label} · 策展 Leader → {partner}（{skill}）", task)
        if relay:
            relays.append(f"### {step_label}\n{relay}")

    full = "\n\n".join(relays)

    log("\n\n" + "=" * 72)
    log("8 步原始产出（累积汇总）")
    log("=" * 72)
    log(full)

    say("")
    say("正在由策展 Agent 整合生成完整《主题展览策划与实施方案》……")
    final_plan = _final_summary(need, full)

    log("\n\n" + "=" * 72)
    log("策展整合《主题展览策划与实施方案》")
    log("=" * 72)
    log(final_plan)

    say("=" * 72)
    say("▼ 最终《主题展览策划与实施方案》")
    say("=" * 72)
    print(final_plan, flush=True)
    say("=" * 72)
    say("8 步全部完成。")
    say(f"详细过程与完整方案见日志：{RUN_LOG}")


if __name__ == "__main__":
    main()
