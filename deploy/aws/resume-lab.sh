#!/usr/bin/env bash
# Depois que o Learner Lab volta (Start Lab), rode dentro da EC2:
#   sudo bash /opt/echomap/deploy/aws/resume-lab.sh
# Sem Elastic IP o IPv4 público muda a cada nova sessão: este script refaz o nome sslip.io do IPv4
# (o IPv6 não muda) e reinicia o Caddy, que pede o certificado do nome novo. Com Elastic IP, ele só
# confere que está tudo de pé e mostra os endereços.
set -euo pipefail
DEPLOY=${DEPLOY:-/opt/echomap/deploy/aws}
ENV_FILE="$DEPLOY/.env"
[ "$(id -u)" = 0 ] || { echo "Rode com sudo."; exit 1; }
[ -f "$ENV_FILE" ] || { echo "Não achei $ENV_FILE: rode o setup-ec2.sh primeiro."; exit 1; }

t=$(curl -fsS -X PUT http://169.254.169.254/latest/api/token -H 'X-aws-ec2-metadata-token-ttl-seconds: 60')
md() { curl -fsS -H "X-aws-ec2-metadata-token: $t" "http://169.254.169.254/latest/meta-data/$1" 2>/dev/null || true; }
IPV4=$(md public-ipv4); IPV6=$(md ipv6)
HOSTS=()
[ -n "$IPV4" ] && HOSTS+=("${IPV4//./-}.sslip.io")
[ -n "$IPV6" ] && HOSTS+=("$(python3 -c 'import ipaddress,sys; print(ipaddress.IPv6Address(sys.argv[1]).compressed.replace(":", "-"))' "$IPV6").sslip.io")
EXTRA=$(grep -oE 'ECHOMAP_HOSTS=.*' "$ENV_FILE" | cut -d= -f2- | tr ',' '\n' | sed 's/^ *//' | grep -v 'sslip\.io$' || true)
[ -n "$EXTRA" ] && while read -r h; do HOSTS+=("$h"); done <<< "$EXTRA"
NEW=$(IFS=,; echo "${HOSTS[*]}" | sed 's/,/, /g')
OLD=$(grep -E '^ECHOMAP_HOSTS=' "$ENV_FILE" | cut -d= -f2-)

cd "$DEPLOY"
if [ "$NEW" != "$OLD" ]; then
  echo "[echomap] Endereço mudou: $OLD -> $NEW"
  sed -i "s|^ECHOMAP_HOSTS=.*|ECHOMAP_HOSTS=$NEW|; s|^PANEL_URL=.*|PANEL_URL=https://${HOSTS[0]}|" "$ENV_FILE"
  docker compose up -d --force-recreate
else
  docker compose up -d
fi
sleep 3
curl -fsS http://127.0.0.1:3000/api/health && echo
for h in "${HOSTS[@]}"; do echo "  Painel: https://$h"; done
echo "  Ponte do notebook (CLOUD_MQTT_URL no .env local): wss://${HOSTS[0]}/mqtt"
