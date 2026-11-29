"""
Cliente LLM compatible con la API de OpenAI (chat/completions con tools y streaming).

Funciona con: OpenAI, OpenRouter, Groq, DeepSeek, Together, z.ai y cualquier
endpoint compatible indicando LLM_BASE_URL.
"""

from __future__ import annotations

import asyncio
import json
import os
from typing import Any

from openai import AsyncOpenAI

BASE_URL = os.environ.get("LLM_BASE_URL", "https://openrouter.ai/api/v1")
API_KEY = os.environ.get("LLM_API_KEY", "")
MODEL = os.environ.get("LLM_MODEL", "deepseek/deepseek-chat-v3-0324:free")
TEMPERATURE = float(os.environ.get("LLM_TEMPERATURE", "0.2"))
MAX_TOKENS = int(os.environ.get("LLM_MAX_TOKENS", "4096"))

_client: AsyncOpenAI | None = None


def model_name() -> str:
    return MODEL


def _get_client() -> AsyncOpenAI:
    global _client
    if _client is None:
        extra_headers = {}
        if "openrouter" in BASE_URL.lower():
            # OpenRouter requiere estas cabeceras informativas
            extra_headers = {
                "HTTP-Referer": "https://github.com/miguelorlandos06/cerebro-ai",
                "X-Title": "Cerebro AI Cluster",
            }
        _client = AsyncOpenAI(
            base_url=BASE_URL,
            api_key=API_KEY or "none",
            default_headers=extra_headers or None,
            timeout=300.0,
            max_retries=2,
        )
    return _client


def check_config() -> dict[str, Any]:
    return {"base_url": BASE_URL, "model": MODEL, "has_key": bool(API_KEY)}


async def chat(
    messages: list[dict[str, Any]],
    tools: list[dict[str, Any]] | None,
    deadline: float,
) -> tuple[str, list[dict[str, Any]]]:
    """Un paso del bucle del agente.

    Devuelve (texto, tool_calls) donde tool_calls es una lista de
    {"id", "name", "arguments_json", "arguments", "command"}.
    Hace streaming del texto en la propia llamada del LLM; el agente decide
    qué reenviar. Si el proveedor no soporta streaming con tools, reintenta
    sin streaming.
    """
    try:
        return await _chat_streaming(messages, tools)
    except Exception as exc:  # noqa: BLE001
        # algunos proveedores no soportan tools+stream: fallback sin stream
        if tools:
            return await _chat_plain(messages, tools, exc)
        raise


async def _chat_streaming(
    messages: list[dict[str, Any]],
    tools: list[dict[str, Any]] | None,
) -> tuple[str, list[dict[str, Any]]]:
    client = _get_client()
    kwargs: dict[str, Any] = {
        "model": MODEL,
        "messages": messages,
        "stream": True,
        "temperature": TEMPERATURE,
        "max_tokens": MAX_TOKENS,
    }
    if tools:
        kwargs["tools"] = tools
        kwargs["tool_choice"] = "auto"

    text_parts: list[str] = []
    tool_fragments: dict[int, dict[str, str]] = {}

    stream = await client.chat.completions.create(**kwargs)
    async for chunk in stream:
        if not chunk.choices:
            continue
        delta = chunk.choices[0].delta
        if delta is None:
            continue
        if delta.content:
            text_parts.append(delta.content)
        if delta.tool_calls:
            for tc in delta.tool_calls:
                frag = tool_fragments.setdefault(tc.index, {"id": "", "name": "", "arguments": ""})
                if tc.id:
                    frag["id"] = tc.id
                if tc.function:
                    if tc.function.name:
                        frag["name"] += tc.function.name
                    if tc.function.arguments:
                        frag["arguments"] += tc.function.arguments
        if chunk.choices[0].finish_reason:
            break

    text = "".join(text_parts).strip()
    tool_calls: list[dict[str, Any]] = []
    for idx in sorted(tool_fragments):
        frag = tool_fragments[idx]
        if not frag["name"]:
            continue
        args_raw = frag["arguments"] or "{}"
        try:
            args = json.loads(args_raw)
        except json.JSONDecodeError:
            args = {"command": "", "error": "argumentos no válidos"}
        tool_calls.append({
            "id": frag["id"] or f"call_{idx}",
            "name": frag["name"],
            "arguments": args_raw,
            "command": str(args.get("command", "")),
            "timeout": args.get("timeout_seconds"),
        })
    return text, tool_calls


async def _chat_plain(
    messages: list[dict[str, Any]],
    tools: list[dict[str, Any]],
    original_exc: Exception,
) -> tuple[str, list[dict[str, Any]]]:
    """Fallback sin streaming (proveedores sin soporte tools+stream)."""
    client = _get_client()
    try:
        resp = await client.chat.completions.create(
            model=MODEL,
            messages=messages,
            tools=tools,
            tool_choice="auto",
            temperature=TEMPERATURE,
            max_tokens=MAX_TOKENS,
        )
    except Exception as exc:  # noqa: BLE001
        raise RuntimeError(f"LLM no disponible (stream: {original_exc}; plain: {exc})") from exc

    msg = resp.choices[0].message
    text = (msg.content or "").strip()
    tool_calls: list[dict[str, Any]] = []
    for tc in msg.tool_calls or []:
        args_raw = tc.function.arguments or "{}"
        try:
            args = json.loads(args_raw)
        except json.JSONDecodeError:
            args = {"command": ""}
        tool_calls.append({
            "id": tc.id,
            "name": tc.function.name,
            "arguments": args_raw,
            "command": str(args.get("command", "")),
            "timeout": args.get("timeout_seconds"),
        })
    return text, tool_calls
