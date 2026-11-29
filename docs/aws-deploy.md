# EchoMap na AWS: EC2 dual-stack (IPv4 + IPv6) com failover local

Runbook do deploy no **AWS Academy Learner Lab** e da demonstração na **Mostra TechDesign (12/12)**.

A ideia central é **local primeiro**. O notebook com a placa é o sistema principal e funciona sozinho. A EC2 é uma **vitrine na internet**: recebe uma cópia ao vivo de tudo, para que qualquer pessoa abra o painel pelo 4G do celular. Se a internet cair ou o Lab pausar no meio da fala, o painel do notebook continua igual e nada se perde: as ocorrências esperam numa fila e sobem quando a conexão volta.

## Arquitetura

```mermaid
flowchart LR
  subgraph corpo["Quem usa"]
    ESP["ESP32 EchoMap<br/>ultrassônicos, IMU, GPS, vibração"]
  end
  subgraph note["Notebook (sistema principal)"]
    LOC["Servidor local<br/>painel :3000 + broker MQTT :1883<br/>SQLite local"]
    PONTE["cloudBridge<br/>fila + horário original"]
  end
  subgraph aws["AWS EC2 t3.small (Ubuntu 24.04, IPv4 + IPv6)"]
    CADDY["Caddy :443<br/>HTTPS automático (Let's Encrypt)"]
    NUVEM["echomap-dashboard (Docker)<br/>painel + broker [::]:1883<br/>SQLite em volume"]
    S3[("S3<br/>GeoJSON das áreas críticas")]
  end
  CEL["Celular dos avaliadores<br/>4G, IPv4 ou IPv6"]
  MAIL["E-mail dos responsáveis<br/>(SMTP)"]

  ESP -- "cabo USB (Serial)" --> LOC
  ESP -. "Wi-Fi local (MQTT 1883)" .-> LOC
  ESP -. "opcional: direto na nuvem (MQTT 1883 com senha)" .-> NUVEM
  LOC --> PONTE
  PONTE -- "wss://host/mqtt (porta 443)" --> CADDY
  CADDY --> NUVEM
  CEL -- "https://host (login)" --> CADDY
  LOC -- "queda, batida, SOS, saída de zona" --> MAIL
  NUVEM -- "LabInstanceProfile (sem chaves)" --> S3
```

| Caminho | Para quê | Se falhar |
|---|---|---|
| Placa → notebook (USB ou Wi-Fi local) | demonstração principal, alertas por e-mail | troca USB ↔ Wi-Fi sozinho |
| Notebook → EC2 (`wss://…/mqtt`, porta 443) | painel na internet para os avaliadores | o painel local nem percebe; a fila guarda até 2000 ocorrências |
| Placa → EC2 direto (MQTT 1883) | mostrar IoT direto na nuvem quando o Wi-Fi do evento permite | `servidor auto` volta para o notebook |
| EC2 → S3 | cópia do Mapa de Acessibilidade (GeoJSON) | o botão avisa e nada mais muda |

Por que a ponte usa a porta 443: Wi-Fi de evento costuma bloquear portas fora de 80/443. O MQTT vai dentro de um WebSocket com TLS, na mesma porta do site.

## O que foi criado na AWS

Provisionado em 28/11/2026 pelo AWS CloudShell do Learner Lab (scripts equivalentes aos passos abaixo):

| Recurso | Valor |
|---|---|
| Região | `us-east-1` (us-east-1a) |
| VPC padrão | IPv4 `172.31.0.0/16` + IPv6 Amazon `2600:1f18:5800:5c00::/56` |
| Subnet pública | `2600:1f18:5800:5c00::/64`, auto-assign IPv6 ligado |
| Rotas | `0.0.0.0/0 → igw` e `::/0 → igw` |
| Security Group | `echomap-prod-sg`: 80/443/1883 em `0.0.0.0/0` e `::/0`; 22 só do IP do desenvolvedor e do EC2 Instance Connect |
| Instância | `echomap-prod`, t3.small, Ubuntu 24.04, gp3 20 GB, IMDSv2 obrigatório, `LabInstanceProfile` (LabRole), Systems Manager online |
| IPv4 (Elastic IP) | `184.73.165.165` → <https://184-73-165-165.sslip.io> |
| IPv6 | `2600:1f18:5800:5c00:2262:31a8:19f8:ffc9` → <https://2600-1f18-5800-5c00-2262-31a8-19f8-ffc9.sslip.io> |
| Bucket | `echomap-backup-<conta>` (acesso público bloqueado) |
| Código | pacote `git archive` (66 arquivos, sem `.env` nem bancos) no bucket, baixado pela EC2 no primeiro boot com link temporário; `setup-ec2.sh` rodou sozinho pelo *user data* |

Sem SSH: comandos na instância vão pelo Systems Manager (`aws ssm send-command`), a partir do CloudShell.

## Primeira instalação (uma vez)

1. **Learner Lab:** em <https://awsacademy.instructure.com/courses/188401>, abra Módulos → Laboratório de aprendizagem → *Iniciar os laboratórios*, clique em **Start Lab**, espere a bolinha ficar verde e clique em **AWS**.
2. **Rede dual-stack** (VPC → *Your VPCs*), na região `us-east-1`:
   - associe à VPC padrão um bloco IPv6 fornecido pela Amazon (*Edit CIDRs → Add new IPv6 CIDR → Amazon-provided*);
   - associe um /64 à subnet pública (*Edit IPv6 CIDRs*) e, em *Edit subnet settings*, ligue *auto-assign IPv6*;
   - na route table da subnet, crie `::/0 → Internet Gateway`, ao lado da rota `0.0.0.0/0 → igw`.
3. **Security Group `echomap-prod-sg`:**

   | Porta | Origem | Para |
   |---|---|---|
   | 80, 443 | `0.0.0.0/0` e `::/0` | painel, HTTPS e `wss://…/mqtt` |
   | 1883 | `0.0.0.0/0` e `::/0` | placa direto na nuvem (exige usuário e senha MQTT) |
   | 22 | só o seu IP `/32` | SSH (opcional: o EC2 Instance Connect pelo navegador também funciona) |

   A porta 3000 **não** é aberta: só o Caddy fala com ela.
4. **Instância:** Ubuntu Server 24.04 LTS, `t3.small`, disco gp3 de 20 GB, subnet acima, IPv4 e IPv6 públicos automáticos, perfil `LabInstanceProfile` e o SG acima. Em *User data*, cole o conteúdo de `deploy/aws/user-data.sh`, trocando a URL do código e o e-mail.
5. **Elastic IP:** aloque um e associe à instância. Assim o IPv4 não muda quando o Lab pausa (o IPv6 já não muda).
6. **Código:** o `setup-ec2.sh` instala Docker, baixa o código (pacote `.tgz` por URL ou `git clone`), gera o `deploy/aws/.env` com senhas fortes, sobe `docker compose` e confere o `/api/health`. Para ver as senhas geradas, dentro da EC2: `sudo grep -E '^(DASHBOARD_|MQTT_)' /opt/echomap/deploy/aws/.env`.
7. **Notebook:** no `applications/dashboard/.env` do notebook (fora do Git):
   ```
   CLOUD_MQTT_URL=wss://<nome-sslip-do-IPv4>/mqtt
   CLOUD_MQTT_USER=echomap
   CLOUD_MQTT_PASS=<MQTT_PASS da EC2>
   ```
   Reinicie o `npm start`. O terminal mostra `[NUVEM] Ponte conectada`, e **Dispositivo → Este painel** mostra **Ponte para a nuvem: Conectada**.

## Checklist de 5 minutos antes da Mostra (12/12)

1. **Ligar o Lab:** Start Lab e espere a bolinha verde. A EC2 volta sozinha, e os containers também (`restart: unless-stopped`). Se ela estiver parada, vá em EC2 → Instances → `echomap-prod` → *Start instance*.
2. **Endereço:** com Elastic IP, o endereço é sempre o mesmo. Sem ele, abra o *EC2 Instance Connect* e rode `sudo bash /opt/echomap/deploy/aws/resume-lab.sh`, que mostra os endereços novos.
3. **Saúde:** abra `https://<host>/api/health` no celular, pelo 4G. Deve mostrar `"status":"ok"` e `"mode":"cloud"`.
4. **Acesso dos avaliadores:** ou crie usuários Visualizador antes, ou ligue o Modo demonstração em **Conta e acesso → Acesso ao painel** (e desligue no fim).
5. **Notebook:** `npm start`, placa no cabo USB e Wi-Fi conectado. No painel local, **Dispositivo → Este painel → Ponte para a nuvem: Conectada**.
6. **Teste rápido:** mexa a mão na frente do sensor. A distância muda no painel local e, ao mesmo tempo, no celular (painel da nuvem, com login).
7. **Plano B (internet ruim):** não precisa fazer nada. Apresente pelo notebook; a ponte reconecta sozinha a cada 5 s e manda as ocorrências guardadas. Se quiser desligar a ponte de vez, apague `CLOUD_MQTT_URL` do `.env` e reinicie.
8. **Plano C (sem notebook):** placa direto na nuvem. Pela Serial: `servidor <IPv4 da EC2>`, com o `MQTT_USER`/`MQTT_PASS` da EC2 no `secrets.h`. Para valer os e-mails nesse caso, mude `EMAIL_ENABLED=1` no `deploy/aws/.env`.

## Economizar o crédito de US$ 50

Custo em `us-east-1`, preços de tabela:

| Item | Ligada | Parada |
|---|---|---|
| t3.small | ~US$ 0,021/h | 0 |
| IPv4 público / Elastic IP | US$ 0,005/h | US$ 0,005/h (Elastic IP parado também cobra) |
| Disco gp3 20 GB | ~US$ 0,002/h | ~US$ 0,002/h |
| S3 (alguns KB) | < US$ 0,01/mês | < US$ 0,01/mês |

Ligada, a instância custa uns **US$ 0,03/h**; parada, uns **US$ 0,17/dia**. Até a Mostra, isso fica bem abaixo de US$ 5.

**Parar a EC2 depois dos testes:** EC2 → Instances → selecione `echomap-prod` → *Instance state → Stop instance*. Também dá pelo terminal do Lab:

```bash
aws ec2 stop-instances --instance-ids $(aws ec2 describe-instances --filters Name=tag:Name,Values=echomap-prod Name=instance-state-name,Values=running --query 'Reservations[].Instances[].InstanceId' --output text)
```

O **End Lab** também para a instância, mas o disco e o Elastic IP continuam cobrando o pouco da tabela. Depois da Mostra, para zerar o custo: *Terminate* na instância, *Release* no Elastic IP e esvaziar e apagar o bucket.

## Segurança

- Nenhuma chave da AWS no código nem no `.env`: o S3 usa o `LabInstanceProfile` pelo serviço de metadados (IMDSv2).
- `deploy/aws/.env` é gerado na EC2 com permissão 600 e está no `.gitignore`, junto com `*.pem`, `*.ppk`, `*.key` e `aws-creds*`. O CI (`check-repo.mjs`) reprova se algum deles for versionado.
- Atrás do Caddy, `TRUST_PROXY=1` e `DASHBOARD_TRUST_LOCALHOST=0`: todo visitante precisa de login, e a API sem sessão responde `401`. Só `/api/health` é aberto, e ele não traz dados pessoais.
- **Usuários na nuvem:**
  - O `DASHBOARD_USER`/`DASHBOARD_PASS` do `deploy/aws/.env` vira o primeiro **admin** da EC2, criado só com o banco vazio. Por isso, atualizar o container não muda o login.
  - Para os avaliadores, entre como admin, abra **Conta e acesso** e crie usuários **Visualizador**: eles veem tudo, mas não mexem em nada.
  - Durante a apresentação, outra opção é ligar o **Modo demonstração**: as telas abrem pelo QR/link sem login, e comandos e configurações continuam exigindo admin. Desligue depois.
  - Se esquecer a senha do admin da nuvem, coloque `DASHBOARD_RESET_ADMIN=1` no `deploy/aws/.env`, rode `docker compose up -d` e depois apague a linha.
- O broker da nuvem exige usuário e senha, tanto na porta 1883 quanto em `/mqtt`. Comandos do painel da nuvem só chegam à placa pela ponte, e apenas `locate`, `haptic` e `diag`.

## Evidências de teste

Testes de 28/11/2026, feitos de fora da instância (AWS CloudShell e Chrome):

1. **IPv4:** `curl -4 -i https://184-73-165-165.sslip.io/api/health` → `HTTP/2 200`, `via: 1.1 Caddy`, `strict-transport-security`, e o JSON com `"mode":"cloud"`, `"ipStack":{"listen":"[::]:3000","dualStack":true,"ipv6Global":true}`. O certificado é do Let's Encrypt (emissor YE2) e vale até 26/02/2027. `http://` → `308` para `https://`.
2. **IPv6:** o Let's Encrypt emitiu o certificado do nome `2600-…sslip.io`, que só tem registro AAAA. Para isso, ele validou o desafio HTTP-01 conectando pela internet no IPv6 público da EC2. Na instância, Caddy escuta em `*:80`/`*:443` e o painel e o broker em `*:3000`/`*:1883` (IPv4 + IPv6), e `curl -6 https://2600-…sslip.io/api/health` → `200`. O CloudShell e a rede do desenvolvedor não têm rota IPv6; por isso a prova externa é a validação do Let's Encrypt. Para repetir de um celular com IPv6 (4G costuma ter), abra o nome `2600-…sslip.io`.
3. **Login e segurança:** sem sessão, `GET /api/state` → `401` e `POST /api/devices/node1/command` → `401`. No navegador, o painel abre em **Entrar no EchoMap** (usuário + senha). `/api/health` é a única rota aberta.
4. **Ponte local → EC2:** um servidor "local" (Node 22 no CloudShell, com o simulador `--all`) com `CLOUD_MQTT_URL=wss://184-73-165-165.sslip.io/mqtt`: `[NUVEM] Ponte conectada`. Depois de 30 s, a nuvem tinha a mesma posição de GPS e as mesmas 4 ocorrências, com os mesmos horários; 336 mensagens enviadas e 3 áreas críticas na nuvem.
5. **Failover:** com o container da nuvem parado (`docker stop`, painel na nuvem `502`), o painel local respondeu `200` em 1 a 2 ms, e a ponte guardou as ocorrências na fila. Com o container de volta: `Ponte conectada (enviando 4 ocorrências guardadas)`. Os dois lados ficaram com **18 ocorrências iguais** (mesmos tipos e horários) e 13 áreas críticas.
6. **Reboot:** `aws ec2 reboot-instances`. Em cerca de 30 s, `/api/health` voltou com `200`, os containers subiram sozinhos (`restart: unless-stopped`), os dados persistiram e a ponte reconectou sem intervenção.
7. **Backup S3:** `POST /api/hotspots/backup` → `{"ok":true,"key":"echomap/hotspots/echomap-barreiras-2026-11-28T16-53-25Z.geojson","bytes":4861}`, usando só as credenciais do `LabInstanceProfile`.
8. **E-mail:** os alertas saem do notebook (SMTP do Gmail, testado em 28/11 com o link do Google Maps). A EC2 fica com `EMAIL_ENABLED=0`, para não chegar e-mail repetido.
