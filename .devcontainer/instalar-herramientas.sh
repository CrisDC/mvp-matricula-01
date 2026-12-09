#!/usr/bin/env bash
# Instala (solo si faltan) las herramientas del MVP: Terraform, AWS CLI, Azure CLI, Google Cloud CLI
# (gcloud y bq), Node.js >= 20, gh, jq y zip; luego las dependencias de los servicios (npm ci).
# Funciona en Ubuntu/Debian (apt), Alpine (apk, p. ej. el "modo de recuperación" de Codespaces)
# y Fedora/RHEL (dnf/yum). Terraform y gcloud se instalan con binarios oficiales en ~/.local.
#   bash .devcontainer/instalar-herramientas.sh
set -uo pipefail

hay() { command -v "$1" >/dev/null 2>&1; }
paso() { printf '\n\033[1;34m==> %s\033[0m\n' "$1"; }
FALLAS=()
fallo() { printf '\033[1;31m   ✘ %s\033[0m\n' "$1"; FALLAS+=("$1"); }

SUDO=""
if [ "$(id -u)" -ne 0 ]; then
  if hay sudo; then SUDO="sudo"; else echo "Se necesita root o sudo para instalar paquetes del sistema."; fi
fi
if hay apt-get; then PM=apt; elif hay apk; then PM=apk; elif hay dnf; then PM=dnf; elif hay yum; then PM=yum
else echo "No se encontró apt, apk, dnf ni yum."; exit 1; fi
DISTRO=$( (. /etc/os-release 2>/dev/null && echo "$PRETTY_NAME") || echo desconocida)
echo "Sistema: $DISTRO · gestor de paquetes: $PM"

pkgs() {  # instala paquetes del sistema; ignora los que no existan en la distribución
  case "$PM" in
    apt) $SUDO env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq "$@" >/dev/null ;;
    apk) for p in "$@"; do $SUDO apk add --no-cache -q "$p" >/dev/null 2>&1 || echo "   (sin paquete $p en apk)"; done ;;
    dnf|yum) for p in "$@"; do $SUDO "$PM" install -y -q "$p" >/dev/null 2>&1 || echo "   (sin paquete $p en $PM)"; done ;;
  esac
}

BIN="$HOME/.local/bin"; mkdir -p "$BIN"
export PATH="$BIN:$PATH"
grep -qs 'HOME/.local/bin' "$HOME/.bashrc" || echo 'export PATH="$HOME/.local/bin:$PATH"' >>"$HOME/.bashrc"
case "$(uname -m)" in aarch64|arm64) A_TF=arm64; A_GC=arm; A_AWS=aarch64 ;; *) A_TF=amd64; A_GC=x86_64; A_AWS=x86_64 ;; esac

paso "Paquetes base"
case "$PM" in
  apt) $SUDO apt-get update -y -qq >/dev/null; pkgs curl ca-certificates gnupg unzip jq zip shellcheck python3 python3-venv ;;
  apk) $SUDO apk update -q >/dev/null; pkgs bash curl ca-certificates unzip jq zip shellcheck python3 py3-pip gcompat libstdc++ ;;
  *) pkgs curl ca-certificates unzip jq zip python3 ;;
esac
hay curl && hay unzip && hay jq || fallo "paquetes base (curl, unzip, jq)"

if ! hay terraform; then
  paso "Terraform (binario oficial de HashiCorp)"
  V=$(curl -fsSL https://checkpoint-api.hashicorp.com/v1/check/terraform | jq -r .current_version)
  if [ -n "$V" ] && curl -fsSL "https://releases.hashicorp.com/terraform/${V}/terraform_${V}_linux_${A_TF}.zip" -o /tmp/tf.zip \
     && unzip -oq /tmp/tf.zip terraform -d "$BIN"; then rm -f /tmp/tf.zip
  else fallo "Terraform"; fi
fi

if ! hay aws; then
  paso "AWS CLI"
  if [ "$PM" = apk ]; then
    pkgs aws-cli                                   # Alpine usa musl: el instalador oficial (glibc) no funciona
  else
    curl -fsSL "https://awscli.amazonaws.com/awscli-exe-linux-${A_AWS}.zip" -o /tmp/awscli.zip \
      && rm -rf /tmp/aws && unzip -q /tmp/awscli.zip -d /tmp \
      && /tmp/aws/install --install-dir "$HOME/.local/aws-cli" --bin-dir "$BIN" --update >/dev/null
    rm -rf /tmp/aws /tmp/awscli.zip
  fi
  hay aws || fallo "AWS CLI"
fi

if ! hay az; then
  paso "Azure CLI"
  if [ "$PM" = apt ]; then
    curl -fsSL https://aka.ms/InstallAzureCLIDeb | $SUDO bash >/dev/null
  else
    # Sin paquete oficial para esta distribución: se instala con pip en un entorno virtual (2 a 4 min).
    [ "$PM" = apk ] && pkgs gcc musl-dev libffi-dev openssl-dev python3-dev linux-headers
    python3 -m venv "$HOME/.local/azure-cli" && "$HOME/.local/azure-cli/bin/pip" install -q --upgrade pip \
      && "$HOME/.local/azure-cli/bin/pip" install -q azure-cli && ln -sf "$HOME/.local/azure-cli/bin/az" "$BIN/az"
  fi
  hay az || fallo "Azure CLI"
fi

if ! hay gcloud; then
  paso "Google Cloud CLI (gcloud y bq)"
  if curl -fsSL "https://dl.google.com/dl/cloudsdk/channels/rapid/downloads/google-cloud-cli-linux-${A_GC}.tar.gz" -o /tmp/gcloud.tgz \
     && tar -xzf /tmp/gcloud.tgz -C "$HOME/.local" \
     && "$HOME/.local/google-cloud-sdk/install.sh" --quiet --usage-reporting false --path-update false --command-completion false >/dev/null; then
    for b in gcloud bq gsutil; do ln -sf "$HOME/.local/google-cloud-sdk/bin/$b" "$BIN/$b"; done
    rm -f /tmp/gcloud.tgz
  fi
  hay gcloud || fallo "Google Cloud CLI"
fi

NODE_MAYOR=$(node --version 2>/dev/null | sed -E 's/^v([0-9]+).*/\1/'); NODE_MAYOR=${NODE_MAYOR:-0}
if [ "$NODE_MAYOR" -lt 20 ]; then
  paso "Node.js (>= 20)"
  case "$PM" in
    apk) pkgs nodejs npm ;;
    apt)
      if [ -s "${NVM_DIR:-$HOME/.nvm}/nvm.sh" ]; then
        # shellcheck disable=SC1091
        . "${NVM_DIR:-$HOME/.nvm}/nvm.sh" && nvm install 22 >/dev/null && nvm alias default 22 >/dev/null
      else curl -fsSL https://deb.nodesource.com/setup_22.x | $SUDO bash - >/dev/null && pkgs nodejs; fi ;;
    *) curl -fsSL https://rpm.nodesource.com/setup_22.x | $SUDO bash - >/dev/null && pkgs nodejs ;;
  esac
  NODE_MAYOR=$(node --version 2>/dev/null | sed -E 's/^v([0-9]+).*/\1/'); [ "${NODE_MAYOR:-0}" -ge 20 ] || fallo "Node.js >= 20"
fi

if ! hay gh; then
  paso "GitHub CLI"
  case "$PM" in
    apk) pkgs github-cli ;;
    apt)
      curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg | $SUDO dd of=/usr/share/keyrings/githubcli-archive-keyring.gpg status=none
      echo "deb [arch=$(dpkg --print-architecture) signed-by=/usr/share/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" \
        | $SUDO tee /etc/apt/sources.list.d/github-cli.list >/dev/null
      $SUDO apt-get update -y -qq >/dev/null && pkgs gh ;;
    *) pkgs gh ;;
  esac
  hay gh || fallo "GitHub CLI"
fi

RAIZ="$(cd "$(dirname "$0")/.." && pwd)"
if hay npm; then
  paso "Dependencias de los servicios (npm ci)"
  for d in servicios/core-aws servicios/pagos-azure; do
    [ -f "$RAIZ/$d/package-lock.json" ] && { (cd "$RAIZ/$d" && npm ci --no-audit --no-fund --loglevel=error) || fallo "npm ci en $d"; }
  done
fi

paso "Versiones instaladas"
hay terraform && terraform version | head -1
hay node && echo "node $(node --version)"
hay aws && aws --version
hay az && az version --query '"azure-cli"' -o tsv 2>/dev/null | sed 's/^/azure-cli /'
hay gcloud && gcloud --version 2>/dev/null | head -1
hay gh && gh --version | head -1

if [ ${#FALLAS[@]} -eq 0 ]; then
  printf '\n\033[1;32mListo. Abre una terminal nueva (o ejecuta: source ~/.bashrc) para que el PATH incluya ~/.local/bin.\033[0m\n'
else
  printf '\n\033[1;31mNo se pudo instalar: %s\033[0m\nCopia la salida completa para revisarla.\n' "${FALLAS[*]}"
  exit 1
fi
