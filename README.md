# 🧠 Cerebro IA — tu clúster IA dev sobre GitHub Actions + Render

Un agente de programación IA **distribuido y casi gratuito**, montado sobre infraestructura gratuita:

```
   ┌─────────────────┐        ┌──────────────────────┐        ┌─────────────────────┐
   │   Run VM        │        │    Cerebro (Render)   │        │   Run Agente IA     │
   │   GitHub        │        │    Go + SQLite        │        │   GitHub            │
   │   Actions       │        │    ─ el cerebro ─     │        │   Actions           │
   │                 │        │                      │        │                     │
   │  ubuntu 24.04   │◀──────▶│  sesiones / chat     │◀──────▶│  FastAPI + LLM      │
   │  upterm SSH     │ hooks  │  streaming SSE       │  SSE   │  Cloudflare Tunnel  │
   │  (relay         │        │  dashboard web        │        │  ejecuta comandos   │
   │   upterm.dev)   │        └──────────┬───────────┘        │  en la VM vía SSH   │
   └─────────────────┘                   │                    └─────────────────────┘
                          ▲              │                    ▲
                          │   ┌──────────┴───────────┐        │
                          └───┤   cliente.py (Termux)  ├───────┘
                              └──────────────────────┘
```

## Flujo completo

1. **`cliente.py start`** dispara dos workflows de GitHub Actions:
   - **Run VM**: arranca una sesión [upterm](https://upterm.dev) en un runner de GitHub, genera una clave SSH efímera y **sube automáticamente el comando SSH al cerebro** (Render).
   - **Run IA**: arranca el agente (FastAPI + LLM con herramientas), lo expone a internet con **Cloudflare Tunnel** y **envía automáticamente la URL al cerebro**.
2. **`cliente.py chat`** crea una sesión en la base SQLite del cerebro y chateas en streaming.
3. Cada mensaje va del cliente → **cerebro** → **agente IA**. Si la IA necesita ejecutar comandos, lo hace por **SSH en la VM** (upterm) y ves la salida en tu terminal.
4. Todo el streaming (texto, comandos, salidas) se reenvía en vivo por SSE.

## Componentes

| Carpeta | Qué es |
|---|---|
| `render-server/` | **El cerebro**: servidor Go (SQLite, hooks, chat, streaming SSE, dashboard web) para Render |
| `ai-run/` | **El agente IA**: FastAPI con bucle de herramientas (`run_command` por SSH) + arranque del túnel Cloudflare |
| `vm-run/` | Scripts de la VM: instalación de herramientas, sesión upterm, keep-alive |
| `.github/workflows/` | `vm.yml` y `ai.yml`: los dos runs de GitHub Actions |
| `cliente/cliente.py` | Cliente de terminal (Termux-friendly, solo librería estándar) |

## Puesta en marcha

### 1. Deploy del cerebro en Render

> Botón rápido: usa el `render.yaml` incluido (Generate values para los tokens).

- Crea un **Web Service** en [render.com](https://render.com) desde este repo (o el ZIP): runtime **Docker**, plan **free**.
- Variables de entorno:
  - `HOOK_TOKEN` — token compartido con los runs (genéralo: `openssl rand -hex 24`)
  - `CLIENT_TOKEN` — token para `cliente.py` y el dashboard
  - `DATABASE_PATH` — `/data/cerebro.db` (con disco; sin disco se usa disco efímero)
- El dashboard queda en `https://TU-SERVICIO.onrender.com/`

### 2. Secrets del repo (arranca todo desde el móvil)

```bash
python cliente.py setup-secrets
# RENDER_URL   = https://TU-SERVICIO.onrender.com
# HOOK_TOKEN   = el mismo de Render
# LLM_API_KEY  = tu key (OpenRouter/OpenAI/Groq/DeepSeek...)
# LLM_BASE_URL = https://openrouter.ai/api/v1   (u otro compatible OpenAI)
# LLM_MODEL    = deepseek/deepseek-chat-v3-0324:free
```

### 3. Cliente en Termux

```bash
pkg install python git
git clone https://github.com/miguelorlandos06/cerebro-ai && cd cerebro-ai/cliente
python cliente.py config --server https://TU-SERVICIO.onrender.com \
       --client-token TU_CLIENT_TOKEN --github-token TU_TOKEN_GH
python cliente.py start        # arranca VM + IA y abre el chat 🚀
```

Comandos del cliente:

| Comando | Qué hace |
|---|---|
| `start [--min 90] [--model X]` | dispara los runs, espera a que estén listos y abre el chat |
| `chat [--nuevo]` | chat (resume el último) |
| `status` | estado de VM y agente IA |
| `ssh [--conectar]` | comando SSH para entrar tú a la VM (o conecta directo) |
| `stop` | cancela los runs y apaga el clúster |
| `sesiones` | lista los chats guardados |
| `setup-secrets` | configura los secrets del repo desde el móvil |

### 4. (Opcional) Entrar tú mismo a la VM

```bash
python cliente.py ssh --conectar
```

## Seguridad

- La sesión upterm usa **clave efímera por run** (`--authorized-keys`): solo quien tenga la clave privada (el cerebro, y tú vía `cliente.py ssh`) puede entrar. El comando SSH que aparece en logs públicos es inútil sin la clave.
- La clave privada viaja **solo** por HTTPS protegida con `HOOK_TOKEN` (run → cerebro) y del cerebro al agente por el túnel Cloudflare (TLS).
- `CLIENT_TOKEN` protege la API del cerebro; `HOOK_TOKEN` protege los hooks.
- Si cierras la sesión SSH de Termux y vuelves a entrar, ejecuta `tmux` dentro para tener sesión persistente.

## Coste

| Pieza | Plan |
|---|---|
| GitHub Actions (repo **público**) | gratis e ilimitado (VM y agente corren aquí) |
| Render (cerebro) | free |
| upterm relay + Cloudflare Tunnel | gratis |

La única pieza de pago potencial es la API del LLM (hay modelos gratuitos en OpenRouter).

## Límites conocidos

- Los jobs de GitHub Actions duran máx. **6 h** (`--min` hasta 330 por seguridad).
- El free de Render reinicia el servicio periódicamente: sin disco montado, la SQLite se reinicia (los chats viejos se pierden). Con un disco de 1 GB ($7/mes plan starter) queda persistente.
- El quick tunnel de Cloudflare cambia de URL en cada arranque; el agente la re-registra automáticamente en el cerebro.

## Desarrollo

```bash
# tests del cerebro (Go)
cd render-server && go test ./...
```
