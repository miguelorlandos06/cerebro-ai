"""
Agente IA de programación para el clúster "Cerebro".

Este servidor corre en un run de GitHub Actions, se expone a internet mediante
Cloudflare Tunnel y recibe del Cerebro (Render) las peticiones de chat.

Flujo:
    1. El Cerebro hace POST /v1/agent con: mensaje, historial y datos SSH de la VM.
    2. El agente ejecuta un bucle LLM con la herramienta `run_command`.
    3. `run_command` ejecuta comandos en la VM vía SSH (upterm).
    4. La respuesta final se transmite en streaming SSE al Cerebro,
       que a su vez la reenvía al usuario (Termux / navegador).
"""

from __future__ import annotations

import json
import os
import re


import time
from typing import Any, AsyncIterator

from fastapi import FastAPI, Header, HTTPException, Request
from fastapi.responses import JSONResponse, StreamingResponse

import llm

app = FastAPI(title="Agente IA Cerebro", version="1.0.0")

HOOK_TOKEN = os.environ.get("HOOK_TOKEN", "")
MAX_ITERATIONS = int(os.environ.get("MAX_ITERATIONS", "16"))
MAX_DEADLINE_S = int(os.environ.get("AGENT_MAX_SECONDS", "480"))
OUTPUT_LIMIT = int(os.environ.get("TOOL_OUTPUT_LIMIT", "8000"))

SYSTEM_PROMPT = """Eres un ingeniero de software senior autónomo trabajando en una máquina virtual Ubuntu 24.04 conectada por SSH.

Tienes la herramienta `run_command(command, timeout_seconds)` para ejecutar comandos en la VM.

Reglas de trabajo:
- Explora antes de asumir: usa `pwd`, `ls`, `cat`, `find` para ver el estado real de los archivos.
- Escribe y modifica código con heredocs (`cat > archivo << 'EOF' ... EOF`) o `python3 -c`.
- PRUEBA siempre lo que construyes (compilar, ejecutar, testear) e itera hasta que funcione.
- Encadena comandos con `&&` o `;` para mantener el contexto de trabajo (cd, activar venv, etc.).
- Si algo falla, lee el error y corrige; no te rindas a la primera.
- No instales servicios pesados ni dejes procesos colgados; usa timeouts.
- Cuando termines, responde con un resumen claro de lo que hiciste y cómo probarlo.
- Responde SIEMPRE en el mismo idioma que el usuario (por defecto, español)."""

TOOLS = [
    {
        "type": "function",
        "function": {
            "name": "run_command",
            "description": "Ejecuta un comando shell en la VM Ubuntu conectada por SSH y devuelve su salida (stdout+stderr, truncada).",
            "parameters": {
                "type": "object",
                "properties": {
                    "command": {
                        "type": "string",
                        "description": "Comando shell a ejecutar (bash). Ej: 'ls -la && cat main.go'",
                    },
                    "timeout_seconds": {
                        "type": "integer",
                        "description": "Timeout del comando en segundos (por defecto 120, máx 300).",
                    },
                },
                "required": ["command"],
            },
        },
    }
]


# --------------------------------------------------------------------------
# Ejecución SSH sobre la VM (upterm)
# --------------------------------------------------------------------------

class VMConnection:
    """Conexión SSH a la VM del clúster (sesión upterm autorizada por clave).

    Usa paramiko (SSH puro en Python): funciona en el runner de GitHub
    Actions y en cualquier entorno sin depender del cliente openssh.
    """

    def __init__(self, host: str, port: int, user: str, private_key: str):
        self.host = host
        self.port = port
        self.user = user
        self.private_key = private_key
        self._pkey = None

    @property
    def available(self) -> bool:
        return bool(self.host and self.user and self.private_key)

    def _key(self):
        if self._pkey is None:
            import io

            import paramiko

            data = io.StringIO(
                self.private_key if self.private_key.endswith("\n") else self.private_key + "\n"
            )
            try:
                self._pkey = paramiko.Ed25519Key.from_private_key(data)
            except paramiko.SSHException:
                data.seek(0)
                self._pkey = paramiko.RSAKey.from_private_key(data)
        return self._pkey

    def run(self, command: str, timeout: int = 120) -> dict[str, Any]:
        import paramiko

        timeout = max(5, min(int(timeout or 120), 300))
        client = paramiko.SSHClient()
        client.set_missing_host_key_policy(paramiko.AutoAddPolicy())
        try:
            client.connect(
                hostname=self.host,
                port=self.port,
                username=self.user,
                pkey=self._key(),
                timeout=20,
                banner_timeout=20,
                auth_timeout=20,
                allow_agent=False,
                look_for_keys=False,
            )
            stdin, stdout, stderr = client.exec_command(command, timeout=timeout)
            chan = stdout.channel

            # vigilar el comando con timeout propio (evita bloqueos infinitos)
            deadline = time.monotonic() + timeout
            while not chan.exit_status_ready():
                while chan.recv_ready():
                    chan.recv(65536)
                while chan.recv_stderr_ready():
                    chan.recv_stderr(65536)
                if time.monotonic() > deadline:
                    chan.close()
                    return {"ok": False, "exit_code": -1, "output": f"[TIMEOUT] el comando superó {timeout}s"}
                time.sleep(0.05)

            exit_code = chan.recv_exit_status()
            output = (
                (stdout.read() or b"").decode(errors="replace")
                + (stderr.read() or b"").decode(errors="replace")
            )
            return {
                "ok": exit_code == 0,
                "exit_code": exit_code,
                "output": truncate(output, OUTPUT_LIMIT),
            }
        except Exception as exc:  # noqa: BLE001
            return {"ok": False, "exit_code": -1, "output": f"[ERROR SSH] {exc}"}
        finally:
            try:
                client.close()
            except Exception:  # noqa: BLE001
                pass


def truncate(text: str, limit: int) -> str:
    text = text or ""
    if len(text) <= limit:
        return text
    return text[: limit // 2] + f"\n\n[... salida truncada, {len(text) - limit} caracteres omitidos ...]\n\n" + text[-limit // 2 :]


# --------------------------------------------------------------------------
# SSE helpers
# --------------------------------------------------------------------------

def sse(event: dict[str, Any]) -> str:
    return "data: " + json.dumps(event, ensure_ascii=False) + "\n\n"


# --------------------------------------------------------------------------
# Endpoint principal
# --------------------------------------------------------------------------

@app.get("/health")
def health():
    return {"ok": True, "service": "agente-ia", "model": llm.model_name()}


@app.post("/v1/agent")
async def agent_endpoint(request: Request, x_hook_token: str = Header(default="")):
    if HOOK_TOKEN and x_hook_token != HOOK_TOKEN:
        raise HTTPException(status_code=401, detail="hook no autorizado")

    payload = await request.json()
    message = (payload.get("message") or "").strip()
    if not message:
        raise HTTPException(status_code=400, detail="message vacío")

    history = payload.get("history") or []
    max_seconds = min(int(payload.get("max_seconds") or MAX_DEADLINE_S), MAX_DEADLINE_S)
    vm_info = payload.get("vm") or {}
    vm = VMConnection(
        host=vm_info.get("host", ""),
        port=int(vm_info.get("port") or 22),
        user=vm_info.get("user", ""),
        private_key=vm_info.get("private_key", ""),
    )

    return StreamingResponse(
        run_agent(message, history, vm, max_seconds),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


async def run_agent(
    message: str,
    history: list[dict[str, str]],
    vm: VMConnection,
    max_seconds: int,
) -> AsyncIterator[str]:
    deadline = time.monotonic() + max_seconds
    started = time.time()

    messages: list[dict[str, Any]] = [{"role": "system", "content": SYSTEM_PROMPT}]
    for m in history[-30:]:
        if m.get("role") in ("user", "assistant") and m.get("content"):
            messages.append({"role": m["role"], "content": m["content"]})
    messages.append({"role": "user", "content": message})

    if vm.available:
        vm_note = f"Herramienta `run_command` disponible. Conexión SSH a la VM: host={vm.host} port={vm.port}."
    else:
        vm_note = "AVISO: la VM no está conectada ahora mismo; responde sin ejecutar comandos y sugiere arrancarla."
    messages.append({"role": "system", "content": vm_note})

    try:
        for _ in range(MAX_ITERATIONS):
            if time.monotonic() > deadline:
                yield sse({"type": "error", "message": "límite de tiempo del agente alcanzado"})
                return

            reply, tool_calls = await llm.chat(messages, TOOLS, deadline)

            if tool_calls:
                if reply:
                    # texto que acompañó a las tool calls: se reenvía como delta
                    yield sse({"type": "delta", "content": reply})
                messages.append({
                    "role": "assistant",
                    "content": reply or None,
                    "tool_calls": [
                        {
                            "id": tc["id"],
                            "type": "function",
                            "function": {"name": tc["name"], "arguments": tc["arguments"]},
                        }
                        for tc in tool_calls
                    ],
                })
                for tc in tool_calls:
                    result = execute_tool(tc, vm, deadline)
                    yield sse({
                        "type": "command",
                        "command": tc["command"],
                    })
                    yield sse({
                        "type": "command_output",
                        "command": tc["command"],
                        "output": result["output"],
                        "exit_code": result["exit_code"],
                    })
                    messages.append({
                        "role": "tool",
                        "tool_call_id": tc["id"],
                        "content": json.dumps(result, ensure_ascii=False),
                    })
                continue

            # respuesta final
            yield sse({"type": "delta", "content": reply})
            yield sse({"type": "done", "content": reply, "elapsed_s": int(time.time() - started)})
            return

        yield sse({"type": "error", "message": f"límite de {MAX_ITERATIONS} iteraciones alcanzado"})
    except Exception as exc:  # noqa: BLE001
        yield sse({"type": "error", "message": f"error del agente: {exc}"})


def execute_tool(tc: dict[str, Any], vm: VMConnection, deadline: float) -> dict[str, Any]:
    if tc["name"] != "run_command":
        return {"ok": False, "exit_code": -1, "output": f"herramienta desconocida: {tc['name']}"}
    if not vm.available:
        return {"ok": False, "exit_code": -1, "output": "la VM no está conectada (sin sesión upterm activa)"}
    remaining = max(10, int(deadline - time.monotonic()))
    timeout = min(tc.get("timeout", 120), remaining, 300)
    return vm.run(tc["command"], timeout=timeout)


@app.get("/")
def root():
    return JSONResponse({"service": "agente-ia", "endpoints": ["/health", "/v1/agent"]})


# Permitir ejecutar también directamente para pruebas:
#   python3 -c "import agent, asyncio; ..."
if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host="127.0.0.1", port=int(os.environ.get("PORT", "8000")))
