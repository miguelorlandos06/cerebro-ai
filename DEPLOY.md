# 🚀 Guía de despliegue — Cerebro IA

De cero a tu clúster IA privado en ~15 minutos. Solo necesitas:

- cuenta en [GitHub](https://github.com) (repo **público** → Actions gratis e ilimitado)
- cuenta en [Render](https://render.com) (plan **free** sirve)
- una API key de un LLM (OpenRouter / OpenAI / Groq / DeepSeek …)
- tu móvil con Termux (o cualquier terminal con Python 3)

---

## 1. Despliega el cerebro en Render

El **cerebro** es el servidor Go de `render-server/`. Lo alojamos en Render:

### Opción A — botón rápido (render.yaml)

1. Haz fork del repo (o sube el ZIP `cerebro-render.zip` a un repo tuyo).
2. En Render: **New + → Web Service → Build from a Git repository** y elige el repo.
   - Runtime: **Docker** (usa el `Dockerfile` incluido)
   - Plan: **Free**
   - Health check path: `/healthz` (ya viene en el `render.yaml`)
   - **IMPORTANTE**: con `render.yaml`, Render genera `HOOK_TOKEN` y `CLIENT_TOKEN`
     automáticamente ("generate value"). **CóPIALOS** de la configuración del
     servicio: los necesitarás en el paso 2 y en Termux.

### Opción B — a mano (ZIP)

1. En Render: **New + → Web Service → Deploy an existing image/build from zip** y sube
   `cerebro-render.zip` (contiene `render-server/` con su `Dockerfile`).
2. Configura:
   - Runtime: **Docker** · Plan: **Free** · Health check: `/healthz`
3. Variables de entorno (**Settings → Environment**):

| Variable | Valor |
|---|---|
| `HOOK_TOKEN` | genéralo: `openssl rand -hex 24` |
| `CLIENT_TOKEN` | otro: `openssl rand -hex 24` |
| `DATABASE_PATH` | `/data/cerebro.db` |

- `HOOK_TOKEN` = secreto compartido entre los runs de GitHub y el cerebro.
- `CLIENT_TOKEN` = el que usarás en `cliente.py` y en el dashboard web.

> ⚠️ **SQLite y el plan free**: el plan free de Render no monta disco persistente y
> reinicia el servicio cada cierto tiempo → **la base de datos (chats) se pierde**
> en cada reinicio. Para persistencia real sube al plan **Starter** ($7/mes) y añade
> un **disco** de 1 GB montado en `/data` (descomenta el bloque `disk` del
> `render.yaml`). Sin disco, todo funciona igual — solo que efímero.

Cuando termine el deploy tendrás algo como `https://cerebro-ai-xxxx.onrender.com`.
Comprueba: `curl https://TU-SERVICIO.onrender.com/healthz` → `{"ok":true,...}`.

---

## 2. Configura los secrets del repo

Los workflows (`vm.yml` y `ai.yml`) necesitan 5 secrets. Hazlo desde el móvil:

```bash
python cliente.py setup-secrets
```

Te preguntará:

| Secret | Valor |
|---|---|
| `RENDER_URL` | `https://TU-SERVICIO.onrender.com` |
| `HOOK_TOKEN` | **el mismo** que pusiste en Render |
| `LLM_API_KEY` | tu key (OpenRouter / OpenAI / Groq / DeepSeek…) |
| `LLM_BASE_URL` | `https://openrouter.ai/api/v1` (o el del proveedor, compatible OpenAI) |
| `LLM_MODEL` | p. ej. `deepseek/deepseek-chat-v3-0324:free` (OpenRouter) o `llama-3.3-70b-versatile` (Groq) |

> `setup-secrets` necesita antes un token de GitHub con permiso `repo`
> (`cliente.py config --github-token TU_TOKEN`). Alternativa manual:
> GitHub → Settings → Secrets and variables → Actions → New repository secret.

---

## 3. Usa el clúster desde Termux (Android)

```bash
# 1. requisitos (Python 3 + git)
pkg install python git

# 2. clona el repo
git clone https://github.com/miguelorlandos06/cerebro-ai
cd cerebro-ai/cliente

# 3. configura a dónde conectarse
python cliente.py config \
    --server https://TU-SERVICIO.onrender.com \
    --client-token TU_CLIENT_TOKEN \
    --github-token TU_TOKEN_GH

# 4. arranca VM + agente IA y chatea
python cliente.py start
```

Comandos:

| Comando | Qué hace |
|---|---|
| `python cliente.py start [--min 90] [--model X]` | dispara los 2 runs de GitHub Actions, espera a que estén listos y abre el chat |
| `python cliente.py chat [--nuevo]` | abre el chat (resume el último) |
| `python cliente.py status` | estado de la VM y del agente IA |
| `python cliente.py ssh [--conectar]` | muestra el comando SSH de la VM (o conecta directo) |
| `python cliente.py stop` | cancela los runs y apaga el clúster |
| `python cliente.py sesiones` | lista tus chats guardados |
| `python cliente.py setup-secrets` | reconfigura los secrets del repo |

Consejo Termux: usa `tmux` dentro de la sesión SSH para que sobreviva si cierras
la app (`pkg install tmux`).

---

## 4. Avisos del plan free

- **Render free se duerme**: el servicio se apaga tras inactividad (primer request
  tarda ~30 s en despertar) y **reinicia periódicamente** → sin disco persistente,
  **la SQLite y los chats se pierden** en cada reinicio. Solución: plan Starter +
  disco en `/data`.
- **La URL del túnel de Cloudflare cambia** en cada arranque del run de IA; el
  agente la re-registra solo en el cerebro — no hay que tocar nada.
- **Los jobs de Actions duran máx. 6 h** (usa `--min` hasta 330).
- Si el LLM da error, el chat te lo dirá por streaming (`✗ LLM no disponible…`):
  revisa `LLM_API_KEY` / `LLM_BASE_URL` / `LLM_MODEL` con `setup-secrets`.

---

## Resumen de piezas

| Pieza | Dónde corre | Coste |
|---|---|---|
| Cerebro (Go + SQLite + dashboard) | Render Web Service | free |
| VM (Ubuntu + upterm SSH) | GitHub Actions | free |
| Agente IA (FastAPI + LLM + Cloudflare Tunnel) | GitHub Actions | free |
| Cliente (`cliente.py`) | tu Termux | — |
| LLM | OpenRouter/OpenAI/Groq/DeepSeek | desde 0 (hay modelos free) |
