"""博查（Bocha）联网搜索封装。

供 Partner（如藏品管理 Agent）在 production 阶段联网搜索真实资料。
API Key 通过环境变量 BOCHA_API_KEY 提供。
"""
from __future__ import annotations

import os

import httpx

BOCHA_API_URL = "https://api.bochaai.com/v1/web-search"
DEFAULT_COUNT = 5


def is_enabled() -> bool:
    """是否已配置博查 API Key。"""
    return bool(os.environ.get("BOCHA_API_KEY", "").strip())


def _format_results(data: dict) -> str:
    """把博查返回结果整理成可读文本。"""
    parts: list[str] = []

    summary = data.get("summary")
    if summary:
        parts.append(f"【摘要】{summary}")

    webpages = data.get("webpages") or data.get("data") or {}
    if isinstance(webpages, dict):
        webpages = webpages.get("webPages") or webpages.get("value") or []

    for item in webpages[:DEFAULT_COUNT]:
        name = item.get("name") or item.get("title") or ""
        snippet = item.get("snippet") or item.get("summary") or item.get("content") or ""
        url = item.get("url") or ""
        if name or snippet:
            parts.append(f"· {name}\n  {snippet}" + (f"\n  {url}" if url else ""))

    return "\n".join(parts) if parts else ""


async def search_async(query: str, count: int = DEFAULT_COUNT) -> str:
    """异步执行博查搜索，返回整理后的文本；未配置 Key 或失败时返回空串。"""
    api_key = os.environ.get("BOCHA_API_KEY", "").strip()
    if not api_key:
        return ""

    payload = {"query": query, "summary": True, "count": count}
    headers = {
        "Authorization": f"Bearer {api_key}",
        "Content-Type": "application/json",
    }
    try:
        async with httpx.AsyncClient(timeout=30.0) as client:
            resp = await client.post(BOCHA_API_URL, headers=headers, json=payload)
            resp.raise_for_status()
            return _format_results(resp.json())
    except Exception as exc:  # noqa: BLE001
        return f"[联网搜索失败: {exc}]"
