#!/usr/bin/env bash
# Prepara la VM (runner de GitHub) como entorno de desarrollo completo.
set -euo pipefail

echo "==> [VM] Instalando herramientas de desarrollo..."

sudo apt-get update -qq
sudo apt-get install -y -qq jq tree unzip ripgrep fd-find ncdu > /dev/null

# entorno python con paquetes útiles
python3 -m pip install --quiet --user pipx httpie 2>/dev/null || true

# git config básico para commits rápidos
git config --global init.defaultBranch main || true
git config --global user.name "${GIT_VM_USER:-Cerebro VM}" || true
git config --global user.email "${GIT_VM_EMAIL:-cerebro-vm@localhost}" || true

# banner de bienvenida
mkdir -p /tmp/cerebro
cat > /tmp/cerebro/BANNER << 'EOF'
   ____                _            _
  / ___|___  _ __  ___| |_ _ __ ___| |     / ___| _   _ ___| |_ ___ _ __ ___
 | |   / _ \| '_ \|_  / __| '__/ _ \ |____| |  _| | | / __| __/ _ \ '_ ` _ \
 | |__| (_) | | | |/ /| |_| | |  __/ |____| |_| | |_| \__ \ ||  __/ | | | | |
  \____\___/|_| |_/___|\__|_|  \___|_|     \____|\__, |___/\__\___|_| |_| |_|
                                                 |___/
EOF

{
  echo
  cat /tmp/cerebro/BANNER
  echo "  VM del clúster Cerebro lista. Herramientas disponibles:"
  echo
} > ~/WELCOME.txt

{
  echo "Sistema: $(lsb_release -ds 2>/dev/null || cat /etc/os-release | head -1)"
  echo "CPU:     $(nproc) núcleos"
  echo "RAM:     $(free -h | awk '/Mem:/ {print $2}')"
  echo
  echo "Versiones:"
  bash --version | head -1
  python3 --version
  node --version 2>/dev/null && echo "  (node)"
  go version 2>/dev/null
  docker --version 2>/dev/null
  java -version 2>&1 | head -1
  echo
  echo "  git, jq, curl, wget, make, gcc, g++, ripgrep (rg), fd (fdfind),"
  echo "  tree, ncdu, unzip, tar, sqlite3, pip, tmux, screen"
} >> ~/WELCOME.txt

echo "==> [VM] Entorno listo:"
bash -c 'cat ~/WELCOME.txt | head -20'
