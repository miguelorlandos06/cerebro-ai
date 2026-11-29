#!/usr/bin/env bash
# Mantiene el run vivo durante N minutos.
# Uso: keep_alive.sh <modo> <minutos> [url_local_health]
#   modo=vm: solo espera.
#   modo=ai: además vigila el agente y el túnel; si mueren, notifica y termina.
set -uo pipefail

MODE="${1:-vm}"
MIN="${2:-90}"
HEALTH="${3:-}"
MIN="${MIN%%m}"           # admite "90m"
if ! [[ "$MIN" =~ ^[0-9]+$ ]]; then MIN=90; fi
if [ "$MIN" -gt 330 ]; then MIN=330; fi

END=$((SECONDS + MIN * 60))
echo "==> [$MODE] Vivo durante $MIN minutos (hasta el minuto $MIN)."

notify_down() {
  # avisa al cerebro de que este run se cae
  RENDER_URL="${RENDER_URL:-}"
  HOOK_TOKEN="${HOOK_TOKEN:-}"
  [ -z "$RENDER_URL" ] && return 0
  local endpoint="vm"; [ "$MODE" = "ai" ] && endpoint="ai"
  curl -s -m 20 -X POST "$RENDER_URL/api/v1/hooks/$endpoint" \
    -H "Content-Type: application/json" -H "X-Hook-Token: $HOOK_TOKEN" \
    -d '{"event":"down"}' > /dev/null || true
}

LAST_OK=0
while [ $SECONDS -lt $END ]; do
  sleep 30
  if [ "$MODE" = "ai" ] && [ -n "$HEALTH" ]; then
    if curl -sf -m 10 "$HEALTH" > /dev/null 2>&1; then
      LAST_OK=$SECONDS
    elif [ $((SECONDS - LAST_OK)) -gt 120 ]; then
      echo "==> [ai] El agente/túnel lleva >2min sin responder; notifico caída y termino."
      notify_down
      exit 0
    fi
  fi
done
echo "==> [$MODE] Tiempo agotado; terminando."
notify_down
