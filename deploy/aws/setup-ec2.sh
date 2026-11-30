#!/usr/bin/env bash
# EchoMap - instala e sobe o painel numa EC2 Ubuntu 24.04 (dual-stack IPv4 + IPv6).
# Idempotente: pode rodar de novo quantas vezes quiser (atualiza o código e reinicia os containers).
#
#   sudo ECHOMAP_SRC_URL='https://...echomap.tgz' ACME_EMAIL=voce@exemplo.com bash setup-ec2.sh
#   sudo REPO_URL=https://github.com/<dono>/Projeto-Embarcados.git BRANCH=main ACME_EMAIL=... bash setup-ec2.sh
#   sudo bash /opt/echomap/deploy/aws/setup-ec2.sh          (de novo, dentro da EC2: só atualiza)
#
# Variáveis opcionais: DASHBOARD_USER, DASHBOARD_PASS, MQTT_PASS, S3_BACKUP_BUCKET, EXTRA_HOSTS
# (ex.: echomap.duckdns.org). Senhas não informadas são geradas e ficam só em
# /opt/echomap/deploy/aws/.env (permissão 600). Nada aqui usa chaves da AWS.
set -euo pipefail

APP_DIR=${APP_DIR:-/opt/echomap}
REPO_URL=${REPO_URL:-https://github.com/fabianacoelhoo/Projeto-Embarcados.git}
BRANCH=${BRANCH:-main}
DEPLOY="$APP_DIR/deploy/aws"
ENV_FILE="$DEPLOY/.env"
log() { printf '\n[echomap] %s\n' "$*"; }

[ "$(id -u)" = 0 ] || { echo "Rode com sudo."; exit 1; }

# ---------- 1. Docker + Compose (pacotes do Ubuntu) ----------
if ! command -v docker >/dev/null || ! docker compose version >/dev/null 2>&1; then
  log "Instalando Docker e Docker Compose..."
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -q
  apt-get install -y -q docker.io docker-compose-v2 git curl ca-certificates
fi
systemctl enable --now docker >/dev/null
id ubuntu >/dev/null 2>&1 && usermod -aG docker ubuntu || true

# ---------- 2. Código ----------
if [ -n "${ECHOMAP_SRC_URL:-}" ]; then
  log "Baixando o código do pacote informado..."
  tmp=$(mktemp -d)
  curl -fsSL "$ECHOMAP_SRC_URL" -o "$tmp/echomap.tgz"
  mkdir -p "$APP_DIR"
  # preserva .env e dados de uma instalação anterior
  tar xzf "$tmp/echomap.tgz" -C "$APP_DIR" --exclude='deploy/aws/.env' --exclude='deploy/aws/data'
  rm -rf "$tmp"
elif [ -d "$APP_DIR/.git" ]; then
  log "Atualizando o código (git pull)..."
  git -C "$APP_DIR" fetch -q origin "$BRANCH" && git -C "$APP_DIR" checkout -q "$BRANCH" && git -C "$APP_DIR" pull -q --ff-only
elif [ ! -f "$DEPLOY/docker-compose.yml" ]; then
  log "Clonando $REPO_URL ($BRANCH)..."
  git clone -q --depth 1 --branch "$BRANCH" "$REPO_URL" "$APP_DIR"
fi
[ -f "$DEPLOY/docker-compose.yml" ] || { echo "Não achei $DEPLOY/docker-compose.yml"; exit 1; }

# ---------- 3. Endereços públicos (metadados IMDSv2) -> nomes sslip.io ----------
imds() {
  local t
  t=$(curl -fsS -X PUT http://169.254.169.254/latest/api/token -H 'X-aws-ec2-metadata-token-ttl-seconds: 60' 2>/dev/null) || return 1
  curl -fsS -H "X-aws-ec2-metadata-token: $t" "http://169.254.169.254/latest/meta-data/$1" 2>/dev/null
}
IPV4=$(imds public-ipv4 || true)
IPV6=$(imds ipv6 || true)
HOSTS=()
[ -n "$IPV4" ] && HOSTS+=("${IPV4//./-}.sslip.io")
if [ -n "$IPV6" ]; then
  # sslip.io: ":" vira "-" (e "::" vira "--"); o endereço da AWS não tem zeros comprimidos no início
  HOSTS+=("$(python3 -c 'import ipaddress,sys; print(ipaddress.IPv6Address(sys.argv[1]).compressed.replace(":", "-"))' "$IPV6").sslip.io")
fi
[ -n "${EXTRA_HOSTS:-}" ] && HOSTS+=("$EXTRA_HOSTS")
[ ${#HOSTS[@]} -gt 0 ] || { echo "Sem IP público (IPv4 ou IPv6) nos metadados da EC2."; exit 1; }
HOST_LIST=$(IFS=,; echo "${HOSTS[*]}" | sed 's/,/, /g')

# ---------- 4. .env de produção (criado uma vez, com senhas fortes) ----------
gen() { openssl rand -base64 32 | tr -dc 'A-Za-z0-9' | head -c "${1:-24}"; }
setkey() { # setkey CHAVE valor: troca a linha (ou acrescenta) sem mostrar o valor; aceita qualquer caractere
  KEY="$1" VAL="$2" python3 - "$ENV_FILE" <<'PY'
import os, sys
p, k, v = sys.argv[1], os.environ['KEY'], os.environ['VAL']
lines = open(p, encoding='utf-8').read().splitlines()
out, done = [], False
for l in lines:
    if l.startswith(k + '='):
        out.append(f'{k}={v}'); done = True
    else:
        out.append(l)
if not done:
    out.append(f'{k}={v}')
open(p, 'w', encoding='utf-8').write('\n'.join(out) + '\n')
PY
}
created=0
if [ ! -f "$ENV_FILE" ]; then
  [ -n "${ACME_EMAIL:-}" ] || { echo "Informe ACME_EMAIL=voce@exemplo.com (conta do Let's Encrypt)."; exit 1; }
  cp "$DEPLOY/.env.example" "$ENV_FILE"
  setkey ACME_EMAIL "$ACME_EMAIL"
  setkey DASHBOARD_USER "${DASHBOARD_USER:-avaliador}"
  setkey DASHBOARD_PASS "${DASHBOARD_PASS:-$(gen 16)}"
  setkey SESSION_SECRET "$(gen 48)"
  setkey MQTT_USER "${MQTT_USER:-echomap}"
  setkey MQTT_PASS "${MQTT_PASS:-$(gen 24)}"
  setkey PANEL_URL "https://${HOSTS[0]}"
  [ -n "${S3_BACKUP_BUCKET:-}" ] && setkey S3_BACKUP_BUCKET "$S3_BACKUP_BUCKET"
  created=1
fi
setkey ECHOMAP_HOSTS "$HOST_LIST"
chmod 600 "$ENV_FILE"

# ---------- 5. Dados persistentes (o container roda como o usuário node, uid 1000) ----------
mkdir -p "$DEPLOY/data"
chown -R 1000:1000 "$DEPLOY/data"

# ---------- 6. Subir ----------
log "Construindo e subindo os containers (a primeira vez leva uns 2 minutos)..."
cd "$DEPLOY"
docker compose up -d --build --remove-orphans
for _ in $(seq 1 40); do
  if curl -fsS http://127.0.0.1:3000/api/health >/dev/null 2>&1; then break; fi
  sleep 3
done
curl -fsS http://127.0.0.1:3000/api/health && echo

log "Pronto. Os containers voltam sozinhos depois de um reboot (Docker habilitado + restart: unless-stopped)."
for h in "${HOSTS[@]}"; do echo "  Painel: https://$h"; done
echo "  MQTT da placa: ${IPV4:-<sem IPv4>}:1883   |   ponte do notebook: wss://${HOSTS[0]}/mqtt"
if [ "$created" = 1 ]; then
  echo "  Senhas geradas em $ENV_FILE (só root lê). Para ver: sudo grep -E '^(DASHBOARD_|MQTT_)' $ENV_FILE"
fi
