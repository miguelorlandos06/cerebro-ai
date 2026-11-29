#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
cerebro cliente.py — tu clúster IA dev desde Termux / cualquier terminal.

Clúster:
    ┌──────────┐   hooks SSH    ┌─────────────────┐   dispatch    ┌────────────────┐
    │  Run VM  │ ─────────────► │  Cerebro (Go +  │ ────────────► │ GitHub Actions │
    │ (upterm) │                │  SQLite/Render)  │               │  Run Agente IA │
    └──────────┘ ◄─────────────└─────────────────┘◄──────────────└────────────────┘
                        SSE streaming + ejecución SSH de comandos

Uso:
    cliente.py config --server URL --client-token T [--repo OWNER/REPO --github-token T]
    cliente.py start [--min 90] [--model MODELO] [--no-chat]   # arranca VM + IA y chatea
    cliente.py chat [--nuevo]                                   # chatea (resume la última sesión)
    cliente.py status                                           # estado de la VM y la IA
    cliente.py ssh [--conectar]                                 # comando SSH para la VM
    cliente.py stop                                             # apaga VM + IA
    cliente.py sesiones                                         # lista tus chats
    cliente.py setup-secrets                                    # configura secrets del repo desde el móvil

Solo usa la librería estándar: funciona en Termux sin instalar nada.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import socket
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path

# --------------------------------------------------------------------------
# config
# --------------------------------------------------------------------------

HOME = Path(os.environ.get("CEREBRO_HOME", str(Path.home())))
CFG_DIR = HOME / ".cerebro"
CFG_FILE = CFG_DIR / "config.json"
STATE_FILE = CFG_DIR / "estado.json"
KEY_FILE = CFG_DIR / "vm_key"

DEFAULT_REPO = "miguelorlandos06/cerebro-ai"

# colores ANSI (se desactivan si no es TTY o NO_COLOR)
class C:
    ok = "\033[32m"
    info = "\033[36m"
    warn = "\033[33m"
    err = "\033[31m"
    dim = "\033[2m"
    bold = "\033[1m"
    violeta = "\033[35m"
    off = "\033[0m"

if os.environ.get("NO_COLOR") or not sys.stdout.isatty():
    for _k in list(vars(C).keys()):
        if not _k.startswith("_"):
            setattr(C, _k, "")


def load_json(path: Path, default):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001
        return default


def save_json(path: Path, data) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    try:
        os.chmod(path, 0o600)
    except OSError:
        pass


def config() -> dict:
    cfg = load_json(CFG_FILE, {})
    cfg.setdefault("server", os.environ.get("CEREBRO_URL", ""))
    cfg.setdefault("client_token", os.environ.get("CEREBRO_TOKEN", ""))
    cfg.setdefault("github_token", os.environ.get("GITHUB_TOKEN", os.environ.get("GH_TOKEN", "")))
    cfg.setdefault("repo", os.environ.get("CEREBRO_REPO", DEFAULT_REPO))
    return cfg


def die(msg: str) -> "None":
    print(f"{C.err}✗ {msg}{C.off}", file=sys.stderr)
    sys.exit(1)


def require_server(cfg: dict) -> str:
    if not cfg["server"]:
        die("sin servidor configurado. Ejecuta:\n  cliente.py config --server https://TU-RENDER.onrender.com --client-token TOKEN")
    return cfg["server"].rstrip("/")


# --------------------------------------------------------------------------
# http (stdlib)
# --------------------------------------------------------------------------

def http_json(method: str, url: str, payload=None, token: str = "", timeout: int = 30, extra_headers=None):
    headers = {"Content-Type": "application/json", "User-Agent": "cerebro-cliente/1.0"}
    if token:
        headers["Authorization"] = "Bearer " + token
    if extra_headers:
        headers.update(extra_headers)
    data = json.dumps(payload).encode() if payload is not None else None
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            body = resp.read().decode("utf-8", "replace")
            return resp.status, (json.loads(body) if body.strip() else {})
    except urllib.error.HTTPError as e:
        body = e.read().decode("utf-8", "replace")
        try:
            detail = json.loads(body).get("error", body)
        except json.JSONDecodeError:
            detail = body
        return e.code, {"error": str(detail)}
    except (urllib.error.URLError, socket.timeout, ConnectionError) as e:
        return 0, {"error": f"sin conexión con {url}: {e}"}


def api(cfg: dict, method: str, path: str, payload=None, timeout: int = 30):
    return http_json(method, require_server(cfg) + path, payload, cfg["client_token"], timeout)


def gh_api(cfg: dict, method: str, path: str, payload=None):
    if not cfg["github_token"]:
        die("sin token de GitHub. Ejecuta:\n  cliente.py config --github-token TU_TOKEN")
    url = "https://api.github.com" + path if path.startswith("/") else path
    status, body = http_json(
        method, url, payload,
        token="", timeout=30,
        extra_headers={
            "Authorization": "Bearer " + cfg["github_token"],
            "Accept": "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28",
        },
    )
    if status == 204:
        return True, {}
    if status == 0:
        die(body.get("error", "sin conexión con GitHub"))
    if status >= 400:
        return False, body
    return True, body


# --------------------------------------------------------------------------
# comandos
# --------------------------------------------------------------------------

def cmd_config(args) -> None:
    cfg = config()
    if args.server:
        cfg["server"] = args.server.rstrip("/")
    if args.client_token:
        cfg["client_token"] = args.client_token
    if args.repo:
        cfg["repo"] = args.repo
    if args.github_token:
        cfg["github_token"] = args.github_token
    if not (args.server or args.client_token or args.repo or args.github_token):
        print(f"{C.bold}Config actual ({CFG_FILE}):{C.off}")
        for k, v in cfg.items():
            shown = (v[:6] + "…") if v and k.endswith("token") else (v or f"{C.dim}(vacío){C.off}")
            print(f"  {k:14} {shown}")
        print(f"\nCambia valores con: cliente.py config --server URL --client-token T --repo O/R --github-token T")
        return
    save_json(CFG_FILE, cfg)
    print(f"{C.ok}✓{C.off} Config guardada en {CFG_FILE}")


def get_status(cfg: dict) -> tuple[bool, bool, dict]:
    status, body = api(cfg, "GET", "/api/v1/status")
    if status != 200:
        die(f"no se pudo consultar el estado ({status}): {body.get('error', body)}")
    vm = body.get("vm") or {}
    ai = body.get("ai") or {}
    return bool(vm.get("up")), bool(ai.get("up")), body


def print_status(vm_up: bool, ai_up: bool, body: dict) -> None:
    vm = body.get("vm") or {}
    ai = body.get("ai") or {}
    print(f"{C.bold}Estado del clúster{C.off}")
    print(f"  VM (upterm) : {C.ok}● ARRIBA{C.off}" if vm_up else f"  VM (upterm) : {C.err}○ caída{C.off}")
    if vm.get("ssh_command"):
        print(f"      {C.dim}{vm['ssh_command']}{C.off}")
    if vm.get("expires_at"):
        print(f"      {C.dim}expira: {vm['expires_at']}{C.off}")
    print(f"  Agente IA   : {C.ok}● ARRIBA{C.off}" if ai_up else f"  Agente IA   : {C.err}○ caído{C.off}")
    if ai.get("url"):
        print(f"      {C.dim}{ai['url']}{C.off}")


def cmd_status(args) -> None:
    vm_up, ai_up, body = get_status(config())
    print_status(vm_up, ai_up, body)


def dispatch_run(cfg: dict, workflow: str, minutes: int, model: str | None) -> None:
    payload = {"ref": "main", "inputs": {"minutes": str(minutes)}}
    if model:
        payload["inputs"]["model"] = model
    ok, body = gh_api(cfg, "POST", f"/repos/{cfg['repo']}/actions/workflows/{workflow}/dispatches", payload)
    if not ok:
        die(f"no se pudo disparar {workflow}: {body.get('message', body)}")
    print(f"  {C.ok}✓{C.off} workflow {C.bold}{workflow}{C.off} disparado")


def cmd_start(args) -> None:
    cfg = config()
    server = require_server(cfg)
    print(f"{C.violeta}🚀 Arrancando el clúster…{C.off}")
    print(f"  cerebro : {server}")
    print(f"  repo    : {cfg['repo']}")
    print()

    vm_up, ai_up, _ = get_status(cfg)
    if vm_up and ai_up and not args.force:
        print(f"{C.ok}✓{C.off} VM y agente IA ya están arriba; nada que arrancar.")
        if not args.no_chat:
            cmd_chat(argparse.Namespace(nuevo=False))
        return

    if not ai_up:
        dispatch_run(cfg, "ai.yml", args.min, args.model)
    else:
        print(f"  {C.info}•{C.off} la IA ya estaba arriba")
    if not vm_up:
        dispatch_run(cfg, "vm.yml", args.min, None)
    else:
        print(f"  {C.info}•{C.off} la VM ya estaba arriba")

    print(f"\n{C.dim}Esperando a los runs (GitHub Actions tarda ~1-3 min en arrancar)…{C.off}")
    t0 = time.time()
    deadline = t0 + args.wait * 60
    while time.time() < deadline:
        vm_up, ai_up, _ = get_status(cfg)
        bar = ("VM:" + ("✓" if vm_up else "…")) + "  " + ("IA:" + ("✓" if ai_up else "…"))
        print(f"\r  [{int(time.time()-t0):>3}s] {bar}   ", end="", flush=True)
        if vm_up and ai_up:
            print(f"\n\n{C.ok}✓ Clúster ARRIBA en {int(time.time()-t0)}s{C.off}")
            if args.no_chat:
                return
            cmd_chat(argparse.Namespace(nuevo=False))
            return
        time.sleep(10)
    print()
    die(f"timeout esperando los runs ({args.wait} min). Revisa: https://github.com/{cfg['repo']}/actions")


def active_runs(cfg: dict, workflow: str) -> list[dict]:
    ok, body = gh_api(cfg, "GET", f"/repos/{cfg['repo']}/actions/workflows/{workflow}/runs?status=active&per_page=10")
    if not ok:
        return []
    return body.get("workflow_runs", [])


def cmd_stop(args) -> None:
    cfg = config()
    print(f"{C.violeta}🛑 Apagando el clúster…{C.off}")
    for wf in ("vm.yml", "ai.yml"):
        for run in active_runs(cfg, wf):
            ok, _ = gh_api(cfg, "POST", f"/repos/{cfg['repo']}/actions/runs/{run['id']}/cancel")
            mark = f"{C.ok}✓{C.off}" if ok else f"{C.err}✗{C.off}"
            print(f"  {mark} cancelado {wf} run {run['id']}")
    # por si el runner no llega a notificar la caída
    api(cfg, "POST", "/api/v1/hooks/vm", {"event": "down"})
    api(cfg, "POST", "/api/v1/hooks/ai", {"event": "down"})
    print(f"{C.ok}✓{C.off} clúster apagado")


def cmd_ssh(args) -> None:
    cfg = config()
    vm_up, _, body = get_status(cfg)
    vm = body.get("vm") or {}
    if not vm_up or not vm.get("user"):
        die("la VM no está arriba. Ejecuta: cliente.py start")
    host, port = vm.get("host"), int(vm.get("port") or 22)
    user = vm["user"]
    print(f"{C.ok}●{C.off} VM activa")
    print(f"  comando público: {C.bold}{vm.get('ssh_command')}{C.off}")
    if vm.get("private_key"):
        CFG_DIR.mkdir(parents=True, exist_ok=True)
        KEY_FILE.write_text(vm["private_key"] if vm["private_key"].endswith("\n") else vm["private_key"] + "\n", encoding="utf-8")
        os.chmod(KEY_FILE, 0o600)
        cmd = f"ssh -i {KEY_FILE} -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -p {port} {user}@{host}"
        print(f"  acceso con clave (recomendado): {C.bold}{cmd}{C.off}")
        print(f"  {C.dim}(la clave efímera del run está en {KEY_FILE}){C.off}")
        if args.conectar:
            ssh_bin = shutil.which("ssh")
            if not ssh_bin:
                die("no existe el comando ssh. En Termux: pkg install openssh")
            print(f"\n{C.dim}Conectando… (Ctrl+D o 'exit' para salir){C.off}\n")
            os.execvp(ssh_bin, ["ssh", "-i", str(KEY_FILE), "-o", "StrictHostKeyChecking=no",
                                "-o", "UserKnownHostsFile=/dev/null", "-p", str(port), f"{user}@{host}"])
    else:
        print(f"  {C.warn}sin clave privada en el cerebro; usa el comando público si la sesión es abierta{C.off}")


def cmd_sesiones(args) -> None:
    cfg = config()
    status, body = api(cfg, "GET", "/api/v1/sessions")
    if status != 200:
        die(f"error listando sesiones: {body.get('error', body)}")
    sesiones = body.get("sessions", [])
    if not sesiones:
        print("aún no hay chats. Empieza con: cliente.py chat --nuevo")
        return
    last = load_json(STATE_FILE, {}).get("last_session")
    for s in sesiones:
        mark = f"{C.violeta}▸{C.off}" if s["id"] == last else " "
        print(f" {mark} {s['id'][:8]}  {s.get('title','')[:40]:<40} {C.dim}{s['created_at'][:16]}{C.off}")


def create_session(cfg: dict, title: str) -> str:
    status, body = api(cfg, "POST", "/api/v1/sessions", {"title": title})
    if status not in (200, 201):
        die(f"no se pudo crear la sesión: {body.get('error', body)}")
    return body["id"]


# --------------------------------------------------------------------------
# chat con streaming SSE
# --------------------------------------------------------------------------

class Impresor:
    """Imprime el streaming con formato bonito."""

    def __init__(self):
        self.done_event = threading.Event()
        self.reset()

    def reset(self):
        self.linea = ""
        self.en_salida = False
        self.hubo_delta = False
        self.done_event.clear()

    def delta(self, texto: str):
        if self.en_salida:
            print()
            self.en_salida = False
        self.hubo_delta = True
        print(texto, end="", flush=True)
        self.linea += texto

    def comando(self, cmd: str):
        if self.linea.strip():
            print()
        self.linea = ""
        print(f"  {C.warn}[VM] ${C.off} {cmd}")

    def salida(self, salida: str, exit_code):
        self.en_salida = True
        for ln in (salida or "").splitlines():
            print(f"  {C.dim}│ {ln}{C.off}")
        estado = f"{C.ok}ok{C.off}" if exit_code == 0 else f"{C.err}exit {exit_code}{C.off}"
        print(f"  {C.dim}└─ {estado}{C.off}")

    def fin(self, contenido=None, error=None):
        if self.hubo_delta and not self.en_salida and (contenido or error is None):
            print()
        self.linea = ""
        if error:
            print(f"{C.err}✗ {error}{C.off}")
        elif contenido and not self.hubo_delta:
            print(contenido)
        print()
        self.done_event.set()


def chat_stream(cfg: dict, session_id: str, printer: Impresor):
    """Hilo que escucha el SSE de la sesión e imprime en vivo."""
    url = require_server(cfg) + f"/api/v1/sessions/{session_id}/events"
    last_seq = 0
    while True:
        try:
            req = urllib.request.Request(url + (f"?since={last_seq}" if last_seq else ""))
            req.add_header("Authorization", "Bearer " + cfg["client_token"])
            with urllib.request.urlopen(req, timeout=300) as resp:
                ev_type = ""
                for raw in resp:
                    line = raw.decode("utf-8", "replace").rstrip("\n")
                    if line.startswith("event:"):
                        ev_type = line.split(":", 1)[1].strip()
                    elif line.startswith("data:"):
                        data = line.split(":", 1)[1].strip()
                        try:
                            obj = json.loads(data)
                        except json.JSONDecodeError:
                            continue
                        if ev_type == "hello":
                            last_seq = obj.get("last_seq", last_seq)
                        elif isinstance(obj.get("seq"), int):
                            last_seq = obj["seq"]
                        _handle_event(ev_type, obj.get("data") or {}, printer)
                        ev_type = ""
        except Exception as e:  # noqa: BLE001
            print(f"\n{C.warn}… reconectando al stream ({e}){C.off}")
            time.sleep(3)


def _handle_event(ev_type, obj, printer: Impresor):
    # obj ya es el campo "data" del evento (contenido real)
    if ev_type == "delta":
        printer.delta(obj.get("content", ""))
    elif ev_type == "command":
        printer.comando(obj.get("command", ""))
    elif ev_type == "command_output":
        printer.salida(obj.get("output", ""), obj.get("exit_code"))
    elif ev_type == "status":
        if obj.get("detail"):
            print(f"{C.dim}⏳ {obj['detail']}{C.off}")
    elif ev_type == "error":
        pass  # el servidor envía siempre un 'done' después del error
    elif ev_type == "done":
        printer.fin(obj.get("content"), obj.get("error"))
    # 'hello' y pings no imprimen nada


def cmd_chat(args) -> None:
    cfg = config()
    state = load_json(STATE_FILE, {})
    if args.nuevo or not state.get("last_session"):
        title = time.strftime("Chat %d/%m %H:%M")
        sid = create_session(cfg, title)
        state["last_session"] = sid
        save_json(STATE_FILE, state)
        print(f"{C.ok}✓{C.off} chat nuevo: {C.bold}{sid[:8]}{C.off}")
    sid = state["last_session"]

    # comprobar que existe
    status, body = api(cfg, "GET", f"/api/v1/sessions/{sid}")
    if status == 404:
        state["last_session"] = sid = create_session(cfg, time.strftime("Chat %d/%m %H:%M"))
        save_json(STATE_FILE, state)
    elif status != 200:
        die(f"no se pudo abrir la sesión: {body.get('error', body)}")

    printer = Impresor()
    hilo = threading.Thread(target=chat_stream, args=(cfg, sid, printer), daemon=True)
    hilo.start()

    print(f"{C.violeta}🧠 Chat abierto ({sid[:8]}) — la IA puede ejecutar comandos en la VM.{C.off}")
    print(f"{C.dim}escribe tu mensaje; 'salir' para terminar, '/estado' para ver el clúster.{C.off}\n")

    while True:
        try:
            texto = input(f"{C.bold}tú ▸{C.off} ").strip()
        except (EOFError, KeyboardInterrupt):
            print(f"\n{C.dim}hasta luego 👋{C.off}")
            return
        if not texto:
            continue
        if texto.lower() in ("salir", "exit", "quit"):
            print(f"{C.dim}hasta luego 👋{C.off}")
            return
        if texto == "/estado":
            vm_up, ai_up, body = get_status(cfg)
            print_status(vm_up, ai_up, body)
            continue
        if texto == "/nuevo":
            sid = create_session(cfg, time.strftime("Chat %d/%m %H:%M"))
            state["last_session"] = sid
            save_json(STATE_FILE, state)
            print(f"{C.ok}✓{C.off} chat nuevo: {sid[:8]}")
            continue
        printer.reset()
        status, body = api(cfg, "POST", f"/api/v1/sessions/{sid}/messages", {"content": texto}, timeout=60)
        if status == 202:
            # el hilo SSE imprime el streaming; esperamos el 'done'
            printer.done_event.wait(timeout=600)
        elif status == 503:
            print(f"{C.err}✗ {body.get('error','')} {C.off}")
            print(f"{C.dim}arranca el clúster con: cliente.py start{C.off}")
        elif status == 409:
            print(f"{C.warn}⏳ {body.get('error','tarea en curso')}{C.off}")
        else:
            print(f"{C.err}✗ {body.get('error', f'HTTP {status}')}{C.off}")


# (el control de fin de tarea lo marca el evento done del Impresor)


# --------------------------------------------------------------------------
# setup-secrets: configura el repo desde el móvil
# --------------------------------------------------------------------------

def cmd_setup_secrets(args) -> None:
    """Configura los secrets del repo de GitHub (RENDER_URL, HOOK_TOKEN, LLM_*)."""
    cfg = config()
    print(f"{C.bold}Configurador de secrets del repo {cfg['repo']}{C.off}\n")
    if not cfg["github_token"]:
        die("necesitas configurar tu token: cliente.py config --github-token TU_TOKEN")

    # validar token contra GitHub
    ok, user = gh_api(cfg, "GET", "/user")
    if not ok:
        die("token de GitHub inválido")
    print(f"{C.ok}✓{C.off} token OK (usuario: {user.get('login')})")

    print(f"""
Necesito estos valores:
 1. RENDER_URL    → URL pública de tu servicio en Render (https://…onrender.com)
 2. HOOK_TOKEN    → el mismo token HOOK_TOKEN de las variables de entorno en Render
 3. LLM_API_KEY   → tu API key del modelo (OpenRouter/OpenAI/Groq/DeepSeek…)
 4. LLM_BASE_URL  → (opcional, por defecto OpenRouter)
 5. LLM_MODEL     → (opcional, por defecto deepseek/deepseek-chat-v3-0324:free)
""")
    valores = {}
    valores["RENDER_URL"] = input("RENDER_URL: ").strip()
    valores["HOOK_TOKEN"] = input("HOOK_TOKEN: ").strip()
    valores["LLM_API_KEY"] = input("LLM_API_KEY: ").strip()
    valores["LLM_BASE_URL"] = input("LLM_BASE_URL [https://openrouter.ai/api/v1]: ").strip() or "https://openrouter.ai/api/v1"
    valores["LLM_MODEL"] = input("LLM_MODEL [deepseek/deepseek-chat-v3-0324:free]: ").strip() or "deepseek/deepseek-chat-v3-0324:free"

    if not (valores["RENDER_URL"].startswith("http") and valores["HOOK_TOKEN"] and valores["LLM_API_KEY"]):
        die("valores insuficientes")

    try:
        from nacl import encoding, public  # type: ignore
    except ImportError:
        die("este comando necesita PyNaCl en Termux:\n  pip install pynacl")

    ok, key = gh_api(cfg, "GET", f"/repos/{cfg['repo']}/actions/secrets/public-key")
    if not ok:
        die(f"no pude obtener la clave pública del repo: {key.get('message', key)}")

    pk = public.PublicKey(key["key"].encode(), encoding.Base64Encoder())
    sealed = public.SealedBox(pk)

    for name, value in valores.items():
        enc = sealed.encrypt(value.encode())
        import base64
        body = {"encrypted_value": base64.b64encode(enc).decode(), "key_id": key["key_id"]}
        ok, resp = gh_api(cfg, "PUT", f"/repos/{cfg['repo']}/actions/secrets/{name}", body)
        mark = f"{C.ok}✓{C.off}" if ok else f"{C.err}✗{C.off}"
        print(f"  {mark} {name}")
        if not ok:
            print(f"      {resp.get('message', resp)}")
    print(f"\n{C.ok}✓ secrets configurados.{C.off} Prueba: cliente.py start")


# --------------------------------------------------------------------------
# main
# --------------------------------------------------------------------------

def main() -> None:
    p = argparse.ArgumentParser(
        prog="cliente.py",
        description="Cliente del clúster Cerebro IA (Termux / terminal)",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog=__doc__.split("Uso:")[-1] if __doc__ else None,
    )
    sub = p.add_subparsers(dest="cmd")

    c = sub.add_parser("config", help="guarda/ver configuración")
    c.add_argument("--server", help="URL del cerebro en Render")
    c.add_argument("--client-token", help="token CLIENT_TOKEN del cerebro")
    c.add_argument("--repo", help="repositorio GitHub (OWNER/REPO)")
    c.add_argument("--github-token", help="token de GitHub para arrancar runs")
    c.set_defaults(fn=cmd_config)

    c = sub.add_parser("start", help="arranca VM + agente IA y abre el chat")
    c.add_argument("--min", type=int, default=90, help="minutos de vida de los runs (máx 330)")
    c.add_argument("--model", default=None, help="modelo LLM para esta sesión (opcional)")
    c.add_argument("--wait", type=int, default=10, help="minutos máx. esperando los runs")
    c.add_argument("--no-chat", action="store_true", help="no abrir el chat al terminar")
    c.add_argument("--force", action="store_true", help="redispara aunque estén arriba")
    c.set_defaults(fn=cmd_start)

    c = sub.add_parser("chat", help="abre el chat (resume la última sesión)")
    c.add_argument("--nuevo", action="store_true", help="empezar un chat nuevo")
    c.set_defaults(fn=cmd_chat)

    c = sub.add_parser("status", help="estado de la VM y la IA")
    c.set_defaults(fn=cmd_status)

    c = sub.add_parser("ssh", help="muestra/conecta el SSH de la VM")
    c.add_argument("--conectar", action="store_true", help="conecta por SSH directamente")
    c.set_defaults(fn=cmd_ssh)

    c = sub.add_parser("stop", help="apaga VM + IA (cancela los runs)")
    c.set_defaults(fn=cmd_stop)

    c = sub.add_parser("sesiones", help="lista los chats")
    c.set_defaults(fn=cmd_sesiones)

    c = sub.add_parser("setup-secrets", help="configura los secrets del repo desde el móvil")
    c.set_defaults(fn=cmd_setup_secrets)

    args = p.parse_args()
    if not getattr(args, "fn", None):
        p.print_help()
        return
    args.fn(args)


if __name__ == "__main__":
    main()
