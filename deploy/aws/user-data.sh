#!/bin/bash
# User data da EC2 (cole em "Advanced details -> User data" ao criar a instância).
# Roda uma vez, como root, no primeiro boot. O log fica em /var/log/echomap-setup.log.
# Troque as duas linhas abaixo: a URL do pacote do código (ou deixe vazia para usar git clone do
# REPO_URL/BRANCH) e o e-mail da conta Let's Encrypt.
export ECHOMAP_SRC_URL='COLE_AQUI_A_URL_DO_PACOTE'
export ACME_EMAIL='voce@exemplo.com'
# export REPO_URL='https://github.com/fabianacoelhoo/Projeto-Embarcados.git' BRANCH='main'
# export S3_BACKUP_BUCKET='echomap-backup-<conta>'

exec > >(tee -a /var/log/echomap-setup.log) 2>&1
set -eu
apt-get update -q && apt-get install -y -q curl ca-certificates
if [ -n "${ECHOMAP_SRC_URL:-}" ] && [ "$ECHOMAP_SRC_URL" != 'COLE_AQUI_A_URL_DO_PACOTE' ]; then
  tmp=$(mktemp -d)
  curl -fsSL "$ECHOMAP_SRC_URL" -o "$tmp/echomap.tgz"
  mkdir -p /opt/echomap && tar xzf "$tmp/echomap.tgz" -C /opt/echomap
  bash /opt/echomap/deploy/aws/setup-ec2.sh
else
  unset ECHOMAP_SRC_URL
  curl -fsSL "https://raw.githubusercontent.com/fabianacoelhoo/Projeto-Embarcados/${BRANCH:-main}/deploy/aws/setup-ec2.sh" -o /tmp/setup-ec2.sh
  bash /tmp/setup-ec2.sh
fi
