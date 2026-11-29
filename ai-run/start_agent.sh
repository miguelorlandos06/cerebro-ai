#!/usr/bin/env bash
# Arranca el servidor del agente IA y lo expone a internet con Cloudflare
# Tunnel; registra la URL pública en el cerebro (Render).
set -euo pipefail

RENDER_URL="${RENDER_URL:-}"
HOOK_TOKEN="${HOOK_TOKEN:-}"
RUN_ID="${GITHUB_RUN_ID:-0}"
PORT="${AGENT_PORT:-8000}"

if [ -z "$RENDER_URL" ] || [ -z "$HOOK_TOKEN" ]; then
  echo "FATAL: faltan RENDER_URL o HOOK_TOKEN (secrets del repo)" >&2
  exit 1
fi
if [ -z "${LLM_API_KEY:-}" ]; then
  echo "FATAL: falta LLM_API_KEY (secret del repo); el agente no puede llamar al modelo" >&2
  exit 1
fi

cd "$(dirname "$0")"

# 1) servidor del agente
echo "==> [IA] Arrancando agente en 127.0.0.1:$PORT ..."
nohup python3 -m uvicorn agent:app --host 127.0.0.1 --port "$PORT" \
  > /tmp/agent.log 2>&1 &
AGENT_PID=$!

for i in $(seq 1 30); do
  if curl -sf -m 3 "http://127.0.0.1:$PORT/health" > /dev/null; then break; fi
  sleep 1
done
curl -sf -m 3 "http://127.0.0.1:$PORT/health" || { echo "FATAL: el agente no arrancó"; tail -30 /tmp/agent.log; exit 1; }
echo "==> [IA] Agente sano: $(curl -s http://127.0.0.1:$PORT/health)"

# 2) túnel Cloudflare (quick tunnel, sin cuenta)
echo "==> [IA] Abriendo túnel Cloudflare..."
if [ ! -x /usr/local/bin/cloudflared ]; then
  curl -sL https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64 \
    -o /tmp/cloudflared && sudo install -m 0755 /tmp/cloudflared /usr/local/bin/cloudflared
fi
nohup cloudflared tunnel --url "http://127.0.0.1:$PORT" \
  > /tmp/tunnel.log 2>&1 &
TUNNEL_PID=$!

URL=""
for i in $(seq 1 60); do
  URL=$(grep -oE 'https://[a-z0-9-]+\.trycloudflare\.com' /tmp/tunnel.log | head -1 || true)
  [ -n "$URL" ] && break
  sleep 2
done
if [ -z "$URL" ]; then
  echo "FATAL: no se pudo abrir el túnel Cloudflare" >&2
  tail -30 /tmp/tunnel.log >&2
  exit 1
fi
echo "::add-mask::$URL"
echo "==> [IA] Túnel abierto (verificando desde internet...)"
sleep 5
if ! curl -sf -m 15 "$URL/health" > /dev/null; then
  echo "WARN: el túnel aún no responde; reintentando en 10s..."
  sleep 10
  curl -sf -m 15 "$URL/health" > /dev/null || echo "WARN: el túnel no pasa el health check externo"
fi

# 3) registrar la URL en el cerebro
echo "==> [IA] Registrando túnel en el cerebro..."
code=$(curl -s -m 30 -o /tmp/hook_resp.json -w "%{http_code}" -X POST \
  "$RENDER_URL/api/v1/hooks/ai" \
  -H "Content-Type: application/json" -H "X-Hook-Token: $HOOK_TOKEN" \
  -d "{\"event\":\"up\",\"run_id\":$RUN_ID,\"url\":\"$URL\"}")
if [ "$code" != "200" ]; then
  echo "FATAL: el cerebro rechazó el registro de la IA (HTTP $code)" >&2
  cat /tmp/hook_resp.json >&2 || true
  exit 1
fi
echo "==> [IA] Registro OK. Agente expuesto y listo."

# 4) watchdog: si el agente o el túnel mueren, terminamos (keep_alive notifica)
(
  while kill -0 "$AGENT_PID" 2>/dev/null && kill -0 "$TUNNEL_PID" 2>/dev/null; do
    sleep 10
  done
  echo "==> [IA] Agente o túnel caído; saliendo del watchdog."
  exit 0
) &
echo "$AGENT_PID" > /tmp/agent.pid
echo "$TUNNEL_PID" > /tmp/tunnel.pid
