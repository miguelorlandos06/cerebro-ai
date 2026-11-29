#!/usr/bin/env bash
# Arranca la sesión upterm de la VM y registra el comando SSH en el cerebro.
#
# - Genera una clave efímera por run (solo esta clave puede entrar).
# - Hostea la sesión con --full-access (exec + sftp + forwarding).
# - Sube al cerebro (Render): comando ssh, host/puerto/usuario y la clave
#   privada por HTTPS, protegida por HOOK_TOKEN.
set -euo pipefail

RENDER_URL="${RENDER_URL:-}"
HOOK_TOKEN="${HOOK_TOKEN:-}"
RUN_ID="${GITHUB_RUN_ID:-0}"
EXPIRA_MIN="${VM_MINUTES:-90}"

if [ -z "$RENDER_URL" ] || [ -z "$HOOK_TOKEN" ]; then
  echo "FATAL: faltan RENDER_URL o HOOK_TOKEN (secrets del repo)" >&2
  exit 1
fi

# 1) clave efímera de esta sesión
mkdir -p "$HOME/.ssh"
chmod 700 "$HOME/.ssh"
KEY="$HOME/.ssh/cerebro_vm_key"
rm -f "$KEY" "$KEY.pub"
ssh-keygen -q -t ed25519 -N "" -f "$KEY" -C "cerebro-vm-$RUN_ID"

# 2) hostear la sesión upterm (detach + JSON)
echo "==> [VM] Hosteando sesión upterm..."
curl -sL https://github.com/owenthereal/upterm/releases/latest/download/upterm_linux_amd64.tar.gz \
  | tar -xz -C /tmp
sudo install -m 0755 /tmp/upterm /usr/local/bin/upterm

UPTERM_JSON=$(mktemp)
upterm host --accept --detach -o json \
  --skip-host-key-check \
  --name "cerebro-vm-${RUN_ID}" \
  --authorized-keys "$KEY.pub" \
  --full-access \
  -- bash > "$UPTERM_JSON"

cat "$UPTERM_JSON" | jq '{status, name, command, access, execution}' || true
SESION=$(jq -r '.sessionId' "$UPTERM_JSON")
if [ -z "$SESION" ] || [ "$SESION" = "null" ]; then
  echo "FATAL: no se pudo hostear la sesión upterm" >&2
  cat "$UPTERM_JSON" >&2
  exit 1
fi
# ocultar el id de sesión en los logs (defensa en profundidad)
echo "::add-mask::$SESION"

# 3) registrar en el cerebro
EXPIRA_ISO=$(python3 -c "from datetime import datetime,timedelta,timezone; print((datetime.now(timezone.utc)+timedelta(minutes=int('${EXPIRA_MIN}'.rstrip('m')))).isoformat())")
python3 - "$UPTERM_JSON" "$KEY" "$RENDER_URL" "$HOOK_TOKEN" "$RUN_ID" "$EXPIRA_ISO" << 'PY'
import json, os, sys, urllib.request
from urllib.parse import urlparse

upterm, key_path, render_url, hook_token, run_id, expira = sys.argv[1:7]
info = json.load(open(upterm))
relay = urlparse(info["host"])  # ssh://uptermd.upterm.dev:22
payload = {
    "event": "up",
    "run_id": int(run_id),
    "ssh_command": info["sshCommand"],
    "join_command": info["joinCommand"],
    "host": relay.hostname,
    "port": relay.port or 22,
    "user": info["sessionId"],
    "private_key": open(key_path).read(),
    "expires_at": expira,
}
req = urllib.request.Request(
    render_url.rstrip("/") + "/api/v1/hooks/vm",
    data=json.dumps(payload).encode(),
    headers={"Content-Type": "application/json", "X-Hook-Token": hook_token},
    method="POST",
)
with urllib.request.urlopen(req, timeout=30) as resp:
    body = json.loads(resp.read().decode() or "{}")
if resp.status != 200 or not body.get("ok"):
    print("FATAL: el cerebro rechazó el registro de la VM:", body, file=sys.stderr)
    sys.exit(1)
print("==> [VM] Registrada en el cerebro: ssh %s@%s (run %s)" % (payload["user"], payload["host"], run_id))
PY
