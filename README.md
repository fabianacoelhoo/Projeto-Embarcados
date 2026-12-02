# EchoMap

[![CI](https://github.com/fabianacoelhoo/Projeto-Embarcados/actions/workflows/ci.yml/badge.svg)](https://github.com/fabianacoelhoo/Projeto-Embarcados/actions/workflows/ci.yml)

**Colete vestível com ESP32 que sente obstáculos dos dois lados e avisa pela vibração. Ele também percebe quedas e batidas e informa a família em tempo real. As quase colisões viram um mapa das barreiras da cidade.**

Projeto da disciplina **Sistemas Embarcados, CESAR School (2026.1)** · Grupo 19 · firmware 2.0.

![Painel do EchoMap: tela Início com a pessoa acompanhada, distâncias dos dois lados, último local e ocorrências recentes](docs/img/telas/inicio.png)

## Sumário

- [A ideia](#a-ideia)
- [Como funciona](#como-funciona)
- [O circuito](#o-circuito)
- [As telas do painel](#as-telas-do-painel)
- [Como rodar](#como-rodar)
- [Conectar o EchoMap ao Wi-Fi](#conectar-o-echomap-ao-wi-fi)
- [Segurança e acesso](#segurança-e-acesso)
- [Mapa de barreiras, alertas por e-mail e nuvem](#mapa-de-barreiras-alertas-por-e-mail-e-nuvem)
- [Mecânica 3D](#mecânica-3d)
- [Qualidade e testes](#qualidade-e-testes)
- [Estrutura do repositório](#estrutura-do-repositório)
- [Status](#status)
- [Glossário](#glossário)
- [Equipe](#equipe)

## A ideia

Uma pessoa com deficiência visual, uma criança com dificuldade de percepção do ambiente ou um idoso pode esbarrar num poste, cair ou se afastar de um lugar seguro sem que ninguém perceba na hora. A bengala alcança o chão à frente. Ela não alcança o retrovisor de um carro, um galho na altura do peito ou uma bicicleta vindo de lado.

O nome junta as duas metades do projeto. O **eco** é o som que os sensores ultrassônicos usam para medir distância. O **mapa** reúne os lugares onde as quase colisões se repetem.

O EchoMap faz três coisas:

1. **Protege na hora, sem depender de internet.** Dois sensores ultrassônicos, um em cada ombro, medem a distância até o que está à esquerda e à direita. Um motor de vibração do mesmo lado avisa no corpo, e a vibração fica mais rápida e forte quanto mais perto e mais rápido o obstáculo chega. Uma parede parada ao lado só gera um toque leve. Uma bicicleta se aproximando gera um aviso forte.
2. **Mantém a família informada.** Quedas, batidas, pedidos de ajuda (botão segurado) e saídas da zona segura chegam ao painel web em segundos, e também por e-mail. Antes de avisar uma queda ou batida, o colete espera 5 s: se a pessoa estiver bem, um clique no botão cancela o alarme.
3. **Mostra onde a cidade é perigosa.** Cada quase colisão com posição de GPS entra num mapa de calor. Os trechos onde elas se repetem viram **áreas críticas**, que podem ser exportadas em GeoJSON ou CSV para levar à prefeitura ou a um sistema de mapas.

Quem acompanha (pais, cuidadores, avaliadores) usa o painel no computador ou no celular, na mesma rede ou de qualquer lugar pela versão na nuvem.

## Como funciona

![Arquitetura do EchoMap: colete, ESP32 com FreeRTOS, servidor local e responsáveis](docs/img/arquitetura.png)

O caminho de uma leitura até a tela do responsável:

1. **No colete**, a ESP32 lê os dois ultrassônicos a cada 60 ms, um de cada vez, para o eco de um não chegar no outro. Ela filtra a leitura e calcula a velocidade com que o obstáculo se aproxima e o **tempo até o impacto (TTC)**. A vibração do lado certo começa no mesmo ciclo, sem esperar rede nenhuma.
2. O **acelerômetro** (MPU-6050) é lido 200 vezes por segundo para detectar queda e batida. O **GPS** (NEO-6M) dá a posição uma vez por segundo. Dentro de casa, onde o GPS não pega, o colete manda as 3 redes Wi-Fi mais fortes para o servidor reconhecer o local.
3. Tudo vira JSON e sai por **dois caminhos ao mesmo tempo**: Wi-Fi (MQTT) e cabo USB (Serial). O servidor descarta as duplicatas. O colete acha o computador do painel sozinho na rede (anúncio UDP), sem digitar IP.
4. O **servidor** (Node.js, no computador) traz um broker MQTT embutido. Ele aplica as regras de alerta (zona segura, âncora rápida, queda, batida, dispositivo offline) e grava leituras e ocorrências em SQLite. Também calcula as áreas críticas e manda e-mails.
5. O **painel web** recebe tudo em tempo real por WebSocket. Pelo painel, o responsável confirma ocorrências, edita zonas seguras e manda comandos ao colete (vibrar para localizar, testar sensores, calibrar, trocar o Wi-Fi).
6. Opcionalmente, uma **ponte** espelha leituras e ocorrências numa instância na AWS. Se a internet cair, o painel local continua igual e a fila sobe depois.

O firmware usa **FreeRTOS** com 7 tarefas divididas nos dois núcleos da ESP32. O núcleo 1 cuida do tempo real: sensores a cada 60 ms, vibração a cada 10 ms e LED. O núcleo 0 cuida de acelerômetro, botão, GPS e rede. Um mutex protege o estado compartilhado. Uma fila leva os eventos, e um semáforo liberado pela interrupção do botão acorda a tarefa dele. Detalhes em [`esp32-esp8266/README.md`](esp32-esp8266/README.md).

### O que o colete faz sozinho

| Situação | Como o colete reage |
|---|---|
| Parede ou pessoa parada ao lado | toque curto e suave só naquele lado, sem ocorrência |
| Algo se aproximando | pulsos que aceleram e ficam mais fortes de 120 cm até 30 cm |
| Impacto em até 1,5 s, ou menos de 25 cm | vibração dupla forte e ocorrência **Quase colisão** (`NEAR_MISS`) |
| Queda ou batida forte | pré-alerta de 5 s (LED âmbar e vibração que acelera); sem clique, vira **Queda detectada** ou **Batida forte detectada** |
| 1 clique durante o pré-alerta | "Estou bem": cancela e registra como descartado |
| Botão segurado 1,5 s | pedido de ajuda (SOS) na hora |
| 2 cliques | **âncora rápida**: zona segura de 100 m por 4 h onde a pessoa está |
| 3 cliques | abre o portal para configurar o Wi-Fi pelo celular |
| Parado por 2 min | economia de energia: sensores a 1 leitura/s e Wi-Fi em modo de baixo consumo; acorda no primeiro movimento |

## O circuito

![Diagrama de ligações do nó principal (ESP32 DevKit de 38 pinos)](schematics/diagrama-ligacoes.png)

Tudo se liga a uma **ESP32 DevKit de 38 pinos** (ESP32-D0WD-V3, 4 MB, USB-C com CP2102), alimentada hoje pelo USB-C. Cada parte do circuito:

- **Ultrassônicos HC-SR04 (esquerdo e direito):** o TRIG recebe um pulso de 10 µs e o sensor emite um som de 40 kHz. O ECHO fica em nível alto pelo tempo que o eco leva para voltar, e a distância sai desse tempo. Os sensores são alimentados em 5 V, então o ECHO passa por um **divisor de 1 kΩ / 2 kΩ** que baixa 5 V para cerca de 3,3 V, o máximo que a ESP32 aceita. O TRIG funciona direto com os 3,3 V da ESP32.
- **Motores de vibração MV50 (um de cada lado):** cada módulo já tem o transistor e o diodo de proteção. O GPIO manda só um sinal **PWM de 20 kHz** (acima da audição, então o motor não chia), e a largura do pulso define a força. Os motores puxam de 60 a 100 mA na partida, por isso ficam no 5 V e não no 3,3 V. Um **capacitor de 100 µF** perto deles segura o pico e evita que a ESP32 reinicie.
- **Acelerômetro MPU-6050:** conversa pelo barramento **I²C** a 400 kHz nos GPIO 26 e 27, porque os pinos padrão 21 e 22 estão com o LED. No boot ele mede a gravidade parado e usa essa posição como referência de "em pé".
- **GPS NEO-6M:** manda frases de texto (NMEA) pela **UART2** a 9600 baud. A ESP32 só precisa ouvir o TX do GPS no GPIO 16.
- **Potenciômetro:** o cursor vai a uma entrada analógica (ADC) e define a distância a partir da qual o colete começa a avisar, de 20 a 200 cm.
- **LED RGB e botão:** o LED mostra o modo e os estados (verde, amarelo e vermelho no radar, azul no portal, âmbar no pré-alerta). O botão usa o pull-up interno e gera uma interrupção ao ser apertado.

Pinos usados:

| Componente | Pinos da ESP32 | Barramento ou sinal |
|---|---|---|
| HC-SR04 esquerdo | TRIG 18 · ECHO 19 | digital, ECHO com divisor 1 kΩ / 2 kΩ |
| HC-SR04 direito | TRIG 25 · ECHO 33 | digital, ECHO com divisor 1 kΩ / 2 kΩ |
| MV50 esquerdo / direito | IN 13 / IN 14 | PWM (LEDC) a 20 kHz |
| MPU-6050 (GY-521) | SDA 26 · SCL 27 | I²C, endereço 0x68 |
| GPS NEO-6M (GY-GPS6MV2) | TX do GPS → 16 · RX do GPS ← 17 | UART2, 9600 baud |
| Potenciômetro WH148 10 kΩ | cursor → 35 | ADC1 |
| LED RGB catodo comum | R 21 · G 22 · B 23 | digital, 220 a 330 Ω em cada cor |
| Push-button 6×6 mm | 4 | interrupção, pull-up interno |
| Bateria (prevista) | 34 | ADC1, divisor ainda não montado |

Alimentação: os HC-SR04 e os MV50 ficam no 5 V (VIN). O potenciômetro, o GPS e o MPU-6050 ficam no 3,3 V. Todos os GND são comuns. A bateria de 3,7 V com carregador TP4056 e elevador MT3608 está prevista e ainda não foi montada.

| Componente | Qtd. | Função |
|---|---|---|
| ESP32 DevKit 38 pinos, USB-C | 1 | cérebro do colete, FreeRTOS |
| HC-SR04 + resistores 1 kΩ e 2 kΩ | 2 | obstáculos à esquerda e à direita |
| Módulo de vibração MV50 + capacitor 100 µF | 2 | aviso tátil de cada lado |
| MPU-6050 (GY-521) | 1 | queda, batida e inclinação |
| GPS NEO-6M (GY-GPS6MV2) | 1 | posição, zonas seguras e mapa de barreiras |
| Potenciômetro WH148 10 kΩ | 1 | distância de aviso (20 a 200 cm) |
| LED RGB 5 mm + 3 resistores de 220 a 330 Ω | 1 | estado e modo |
| Push-button 6×6 mm | 1 | modo, âncora, portal, SOS e "Estou bem" |

<p align="center"><img src="docs/img/montagem-protoboard.jpg" alt="Montagem do circuito na protoboard" width="560"></p>

Tabela completa, placa confirmada com `esptool` e como ligar os motores em [`schematics/README.md`](schematics/README.md). O diagrama é gerado a partir dos pinos do firmware por [`schematics/gerar_diagrama.py`](schematics/gerar_diagrama.py).

## As telas do painel

As capturas abaixo usam o simulador da ESP32 (`npm run simulate:all`) e dados de demonstração. Nelas o mapa aparece sem o fundo de ruas. Com internet, o painel desenha as ruas por baixo.

| | |
|---|---|
| **Ao vivo**: distância de cada lado, se o obstáculo está parado ou se aproximando, força de cada motor, equilíbrio e botões para vibrar, testar sensores e ver no mapa. | **Ocorrências**: linha do tempo por dia, com filtros por críticas, aproximações e descartadas no "Estou bem". |
| ![Tela Ao vivo](docs/img/telas/ao-vivo.png) | ![Tela Ocorrências](docs/img/telas/ocorrencias.png) |
| **Mapa**: mapa de calor pelo risco de cada trecho, pontos críticos, zona segura, trajeto, legenda e camadas. | **Área crítica**: um clique na lista leva o mapa até o trecho e abre o resumo com risco, ocorrências e lado. |
| ![Tela Mapa](docs/img/telas/mapa.png) | ![Resumo de uma área crítica no Mapa](docs/img/telas/mapa-area-critica.png) |
| **Detalhe do alerta**: as leituras no momento, o que aconteceu antes e depois, a posição e os botões de ação. | **Movimento**: inclinação, aceleração do último minuto e quedas e batidas. |
| ![Detalhe de um alerta](docs/img/telas/alerta.png) | ![Tela Movimento](docs/img/telas/movimento.png) |
| **Dispositivo**: conexão, latência, energia, calibração, Wi-Fi do colete, teste dos avisos no corpo e alertas por e-mail. | **Conta e acesso**: perfil, senha, usuários com papéis, sessões e regras de acesso. |
| ![Tela Dispositivo](docs/img/telas/dispositivo.png) | ![Tela Conta e acesso](docs/img/telas/conta.png) |

No celular, a navegação vai para abas embaixo, e no Mapa o painel lateral fica abaixo do mapa. Há tema claro e escuro (botão no topo).

![Painel no celular: Início, Ao vivo e Mapa](docs/img/telas/celular.png)

<details>
<summary>Tema claro</summary>

![Tela Ao vivo no tema claro](docs/img/telas/ao-vivo-claro.png)

</details>

## Como rodar
> **Antes de começar, tenha em mãos:**
> - o colete montado (ou use o simulador, que dispensa a placa);
> - um cabo USB-C **de dados**, e não só de carga;
> - uma rede Wi-Fi de **2,4 GHz**, porque a ESP32 não enxerga 5 GHz;
> - o computador do painel na mesma rede do colete.

### O que instalar

- **Painel e servidor:** Node.js 22.13 ou mais novo.
- **Firmware:** VS Code com a extensão PlatformIO IDE.
- **Testes do firmware no PC:** um compilador C++ (`g++`).
- **Opcional:** Python 3.10+ para os modelos 3D e para gerar os diagramas.

### 1. Painel e servidor (no computador)

```bash
cd applications/dashboard
npm install
cp .env.example .env      # usuário e senha do painel, MQTT com senha, e-mail de alerta (tudo opcional)
npm start                 # http://localhost:3000 · broker MQTT em :1883
```

- No próprio computador, o painel abre direto como administrador.
- Em outro aparelho da rede (`http://<IP-do-PC>:3000`), ele pede usuário e senha. O primeiro administrador vem de `DASHBOARD_USER` e `DASHBOARD_PASS` no `.env`. Sem eles, o servidor gera uma senha e mostra no terminal (linha `[SENHA]`), e ela pede troca no primeiro acesso.
- O fundo do Mapa usa o OpenStreetMap. Para o fundo escuro e claro da CARTO, peça a chave gratuita em <https://carto.com/basemaps/apikey> e coloque em `CARTO_BASEMAPS_KEY` no `.env`.

Todas as variáveis estão comentadas em [`applications/dashboard/.env.example`](applications/dashboard/.env.example).

### 2. Sem a placa: simulador

Em outro terminal, com o `npm start` rodando:

```bash
npm run simulate          # só os 2 ultrassônicos
npm run simulate:all      # tudo, como o firmware atual: GPS, acelerômetro, eventos e bateria
```

O simulador manda o mesmo JSON do firmware: quase colisões, quedas canceladas no "Estou bem", pedidos de ajuda e saídas da zona segura. Outras opções (`--interno`, `--ancora`, `--economia`, `--device node2`) estão no começo de [`tools/simulator.js`](applications/dashboard/tools/simulator.js).

### 3. Firmware (ESP32)

1. Abra a pasta `esp32-esp8266/no-principal` no VS Code com o PlatformIO.
2. **Build → Upload → Serial Monitor** (115200 baud). Se o `npm start` estiver usando o cabo, clique antes em **Liberar a porta** na tela Dispositivo.
3. Deixe o colete parado por 1 s depois de ligar: é quando o acelerômetro mede a posição "em pé".
4. Conecte o colete ao Wi-Fi (próxima seção).

O `include/secrets.h` é opcional (modelo em `secrets.example.h`) e fica fora do git. O que for salvo pelo painel, pelo portal ou pela Serial tem prioridade sobre ele.

### 4. Testes

```bash
cd applications/dashboard
npm run check:all   # tudo: higiene do repositório, sintaxe, npm test e testes do firmware no PC
npm test            # só o servidor e o painel (10 conjuntos)
```

### Resumo dos comandos

Todos rodam dentro de `applications/dashboard`:

| Comando                | Para que serve                                    |
| ---------------------- | ------------------------------------------------- |
| `npm install`          | instala as dependências                           |
| `npm start`            | sobe o painel (:3000) e o broker MQTT (:1883)     |
| `npm run simulate:all` | simula o colete completo, sem a placa             |
| `npm test`             | testes do servidor e do painel                    |
| `npm run check:all`    | todas as verificações, incluindo o firmware no PC |

### 5. Nuvem (opcional)

O painel também roda numa EC2 da AWS com Docker e HTTPS automático, em IPv4 e IPv6. Instalação, checklist de 5 minutos para a apresentação, custos e como parar a instância estão em [`docs/aws-deploy.md`](docs/aws-deploy.md).

## Conectar o EchoMap ao Wi-Fi

Não é preciso regravar o firmware nem digitar o IP do computador. Use uma rede de **2,4 GHz** (a ESP32 não enxerga 5 GHz) e deixe o `npm start` rodando no PC, na mesma rede.

Toda rede nova é **testada antes de ser salva**. Se não conectar em 20 s, o EchoMap volta para a rede anterior e diz o motivo (senha incorreta, rede não encontrada...). Enquanto testa, o LED pisca em azul-claro.

### Jeito 1: pelo painel (mais fácil)

1. Rode `npm start` e ligue o EchoMap no **cabo USB**. O servidor acha a placa sozinho (CP210x, CH340/CH9102, FTDI ou USB nativo da ESP32; portas Bluetooth são ignoradas). Com mais de uma placa, escolha a porta no painel.
2. Abra `http://localhost:3000` → **Dispositivo** → **Wi-Fi do EchoMap**. O selo no topo mostra por onde a configuração vai: **via cabo USB (COMx)**, **via Wi-Fi** ou **EchoMap desconectado**.
3. Clique em **Usar a rede deste computador** para preencher o nome da rede. No Windows, **Preencher a senha salva do Windows** traz a senha (só abrindo o painel no próprio PC). Ou digite rede e senha.
4. Clique em **Conectar a esta rede**. O teste e as mensagens da placa aparecem ali mesmo.

Se o computador estiver numa rede de 5 GHz, o painel avisa. Funciona se o roteador usa o mesmo nome nas duas faixas; senão, use o nome da rede de 2,4 GHz.

**Gravar o firmware com o servidor rodando:** o servidor fica com a porta USB. Clique em **Liberar a porta** antes do Upload; depois de 3 minutos ele volta a usar o cabo sozinho. `npm start -- --serial COM5` fixa uma porta e `npm start -- --sem-usb` desliga a detecção.

### Jeito 2: pelo celular

1. Dê **3 cliques rápidos** no botão do EchoMap (ou, no painel, **Dispositivo → Conectar pelo celular → Abrir o portal no dispositivo**). O LED fica azul, pulsando. Na primeira vez, sem rede salva, o portal abre sozinho.
2. No celular, entre na rede **`EchoMap-node1`**, senha **`echomap123`**, ou aponte a câmera para o QR code da tela Dispositivo.
3. A página abre sozinha (se não abrir, acesse `192.168.4.1`). Toque na rede da casa, digite a senha e toque em **Testar e salvar**. Depois volte o celular para a sua rede.

### Jeito 3: pela Serial

```
wifi "Nome da rede" "senha"      testa e salva a rede
status                           estado completo em JSON
rede                             mostra rede, IP, servidor e último erro
portal                           abre o portal do celular
servidor auto                    acha o PC sozinho (ou: servidor 192.168.0.10)
esquecer                         apaga a rede salva e abre o portal
```

### Se não conectar

| O que aparece | O que fazer |
|---|---|
| "senha incorreta" | digite a senha de novo (maiúsculas contam) |
| "rede não encontrada" | a rede está longe ou é de 5 GHz; use a de 2,4 GHz ou o roteador do celular |
| Wi-Fi conecta, mas "Procurando o painel na rede..." não para | o `npm start` precisa estar rodando na mesma rede; redes de faculdade e empresa costumam isolar os aparelhos: use o roteador do celular em 2,4 GHz |
| "Painel ... não respondeu" | libere a porta TCP 1883 no firewall do Windows e deixe a rede como **Privada** |
| "O EchoMap está no Wi-Fi, mas não alcança este servidor" | clique em **Encontrar o servidor automaticamente** (ou `servidor auto` na Serial) |

Para liberar o firewall (PowerShell como administrador):

```powershell
New-NetFirewallRule -DisplayName "EchoMap MQTT" -Direction Inbound -Protocol TCP -LocalPort 1883 -Action Allow -Profile Private
```

## Segurança e acesso

![Tela de login do painel](docs/img/telas/login.png)

- **Usuários e papéis:** **Admin** faz tudo, inclusive configurar a placa, as zonas e os usuários. **Visualizador** (acompanhante ou avaliador) vê as telas e só muda a própria conta. Os usuários são gerenciados em **Conta e acesso**, e não há cadastro público.
- **Senhas e sessões:** senhas com hash scrypt e sal por usuário. As sessões ficam no SQLite, podem ser encerradas uma a uma e têm duração configurável (1 h a 7 dias). Senhas erradas seguidas bloqueiam o login por alguns minutos (`429`). Uma senha gerada pelo painel pede troca no primeiro acesso.
- **Modo demonstração** (opcional): qualquer pessoa com o endereço vê as telas de monitoramento sem login. Comandos e configurações continuam exigindo administrador.
- **No próprio computador** o painel abre direto como admin; com `DASHBOARD_TRUST_LOCALHOST=0`, até o próprio PC precisa entrar.
- **Broker MQTT:** com `MQTT_USER` e `MQTT_PASS` no `.env`, o broker só aceita clientes com essas credenciais (as mesmas vão no `secrets.h` do firmware). Em qualquer caso, só o servidor publica comandos em `echomap/<id>/cmd`.
- **Segredos fora do git:** `.env`, `secrets.h`, bancos `.db`, chaves e arquivos locais do assistente estão no `.gitignore`, e o CI reprova se algum deles for versionado.

Detalhes e API em [`applications/dashboard/README.md`](applications/dashboard/README.md#usuários-papéis-e-acesso-ao-painel).

## Mapa de barreiras, alertas por e-mail e nuvem

### Áreas críticas e exportação

Cada quase colisão ou impacto com posição de GPS (do evento ou a mais próxima em ±5 s) soma pontos numa célula de **geohash** de precisão 8, um trecho de rua de cerca de 19 × 38 m. O **risco** de cada trecho vai de 0 a 100. Ele cresce com o número de ocorrências e conta em dobro as críticas (impacto ou TTC ≤ 1 s). Também sobe quanto menor a distância média e perde força com o tempo (meia-vida de 30 dias).

Na tela **Mapa**:

- o mapa de calor tem a cor e a força de cada trecho pelo risco;
- os marcadores aparecem só nos 5 trechos de maior risco e nos que têm risco 70 ou mais;
- o período (24 h, 7 dias, 30 dias, Tudo) vale para o mapa, a lista e a exportação;
- **Exportar áreas críticas** baixa GeoJSON ou CSV.

A API equivalente é `GET /api/hotspots` e `GET /api/hotspots/export?format=geojson|csv`. A telemetria bruta é apagada depois de `RETENTION_DAYS` (padrão 30); ocorrências e áreas críticas ficam.

### Alertas por e-mail

O servidor manda e-mail para `ALERT_EMAIL_TO` quando há:

- **queda** confirmada;
- **batida forte** confirmada;
- **pedido de ajuda** (SOS);
- **saída da zona segura**.

Ele não manda para quase colisões nem para alertas cancelados no "Estou bem". O e-mail traz o horário de Recife e um link do Google Maps. Cada tipo espera 180 s antes de repetir, e o envio tenta de novo duas vezes. Provedores: `smtp` (Gmail, Outlook...), `ses` (Amazon SES) e `mock` (só registra). Configuração em [`applications/dashboard/README.md`](applications/dashboard/README.md#alertas-por-e-mail).

### Nuvem (AWS) com o computador como sistema principal

O computador com a placa continua sendo o sistema principal. Com `CLOUD_MQTT_URL` no `.env`, uma ponte espelha leituras, ocorrências e áreas críticas numa EC2 por `wss://<host>/mqtt` (porta 443, que passa até por Wi-Fi de evento). Se a internet cair, o painel local não muda e as ocorrências esperam numa fila com o horário original.

A EC2 (AWS Academy Learner Lab, `t3.small`, Docker e Caddy com HTTPS do Let's Encrypt) atende em IPv4 e IPv6 e abre pelo 4G de qualquer celular, com login. Enquanto o Lab está ligado, os endereços são <https://184-73-165-165.sslip.io> (IPv4) e <https://2600-1f18-5800-5c00-2262-31a8-19f8-ffc9.sslip.io> (IPv6). `GET /api/health` mostra o modo, o MQTT, a pilha IPv4/IPv6 e o estado da ponte sem login. As áreas críticas também podem ir para um bucket S3 em GeoJSON. Passo a passo e evidências em [`docs/aws-deploy.md`](docs/aws-deploy.md).

## Mecânica 3D

| Case central | Suporte "farol" (ultrassônico + motor) | Case do GPS no ombro |
|---|---|---|
| ![Case central](hardware/cad/renders/central_case/iso.png) | ![Suporte farol com o cone do ultrassônico](hardware/cad/renders/headlight_haptic_mount/iso.png) | ![Case do GPS](hardware/cad/renders/gps_shoulder_case/iso.png) |
| ESP32, MPU-6050 em prateleira rígida, potenciômetro, LED, botão e USB-C acessível | HC-SR04 por fora, com o cone de 15° livre; motor MV50 por dentro, encostado no peito | NEO-6M com só 1,2 mm de plástico sobre a antena |

Todos os cases são **sem parafuso** (snap-fit, catraca e dobradiça viva), feitos em Python com build123d. Um script (`verify.py`) confere cada peça antes de exportar: malha fechada, colisão com cada componente e com o cone do sensor, deformação dos encaixes e balanço sem suporte de impressão. STL e STEP prontos, cartão de tolerância e guia de impressão em [`hardware/cad/`](hardware/cad/).

## Qualidade e testes

- **CI no GitHub Actions** ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)), em todo push e pull request para `main` e `feat/**`, com 4 tarefas:
  1. testes do firmware no PC (g++ com `-Wall -Wextra -Werror`);
  2. build do PlatformIO, com uso de RAM e Flash no resumo;
  3. `npm test` do painel;
  4. higiene do repositório: nenhum segredo versionado e nenhuma imagem quebrada nos README.
- **Firmware testado sem a placa:** queda e batida (17 cenários), TTC (13), pré-alerta (14), energia (8), linguagem háptica (13), calibração (13), cliques (7) e assinatura de Wi-Fi (10).
- **Servidor:** 10 conjuntos de testes. Cobrem protocolo, login e papéis, áreas críticas, e-mail, nuvem, painel, eventos, calibração, zonas e âncora, e cabo USB.
- **Para contribuir:** branch, padrão dos commits e o que rodar antes do pull request estão em [`CONTRIBUTING.md`](CONTRIBUTING.md).

## Estrutura do repositório

| Pasta | Conteúdo |
|---|---|
| [`esp32-esp8266/`](esp32-esp8266/) | Firmware do colete (ESP32 + FreeRTOS, PlatformIO) e testes da lógica no PC |
| [`applications/dashboard/`](applications/dashboard/) | Servidor (Node.js, broker MQTT, SQLite, regras de alerta) e painel web, no mesmo projeto: `server/` e `public/` |
| [`schematics/`](schematics/) | Diagrama de ligações, tabela de pinos e como ligar os motores |
| [`hardware/cad/`](hardware/cad/) | Cases e suportes 3D sem parafuso: código, STL/STEP, renders e validação |
| [`docs/`](docs/) | Arquitetura, protocolo completo ([`protocol.md`](docs/protocol.md)), deploy na AWS, protótipo, capturas das telas, fotos, relatório do check point e [relatório final](docs/relatorio-final/Projeto_Embarcados_Grupo19.pdf) (modelo SBC) |
| [`deploy/aws/`](deploy/aws/) | Docker Compose (painel + Caddy com HTTPS) e scripts da EC2 e do Learner Lab |
| [`scripts/`](scripts/) | `check-all.mjs` (todas as verificações) e `check-repo.mjs` (higiene do repositório) |
| [`.github/`](.github/) | CI, modelo de pull request e de issues |

## Status

Atualizado em 30/11/2026 (firmware 2.0).

| Parte | Situação |
|---|---|
| Firmware com FreeRTOS: 2 ultrassônicos, 2 motores MV50, LED, botão e potenciômetro | pronto |
| Quase colisão por tempo até o impacto (TTC) e linguagem háptica de 7 padrões | pronto, testado no PC |
| Queda, batida e inclinação (MPU-6050) com pré-alerta "Estou bem" | pronto, testado no PC |
| GPS, zonas seguras editáveis e âncora rápida (2 cliques) | pronto |
| Local interno pelo Wi-Fi quando o GPS não pega | pronto |
| Calibração assistida (30 s andando) e economia de energia | pronto |
| Wi-Fi pelo painel, pelo celular ou pela Serial, com teste antes de salvar e servidor achado sozinho | pronto |
| Painel web com 7 telas, tema claro e escuro, versão para celular | pronto |
| Usuários com papéis, sessões e modo demonstração | pronto |
| Mapa de calor por risco, áreas críticas e exportação GeoJSON/CSV | pronto |
| Alertas por e-mail (SMTP, Amazon SES ou mock) | pronto, envio real conferido |
| Nuvem na AWS (IPv4 + IPv6, HTTPS), ponte local → nuvem e cópia no S3 | no ar quando o Lab está ligado |
| CI com 4 tarefas | pronto |
| Cases 3D sem parafuso | modelados e validados; falta imprimir e conferir as medidas dos módulos |
| Bateria (3,7 V + TP4056 + MT3608) e medição no GPIO 34 | não montada; a regra de bateria baixa já existe no servidor |

**Legenda da coluna Situação:**

- **pronto**: implementado e funcionando;
- **pronto, testado no PC**: a lógica tem testes automáticos que rodam sem a placa;
- **no ar quando o Lab está ligado**: depende do AWS Academy Learner Lab ativo;
- **não montada / falta imprimir**: item previsto, ainda sem montagem física.

## Glossário

**Hardware e eletrônica**

| Termo | O que é |
|---|---|
| ESP32 | Microcontrolador de dois núcleos com Wi-Fi e Bluetooth. É o cérebro do colete. |
| GPIO | Pino de entrada e saída da ESP32. Cada sensor e atuador usa um ou mais. |
| HC-SR04 | Sensor ultrassônico. Mede a distância pelo tempo que o eco de um som de 40 kHz leva para voltar (2 a 400 cm). |
| Eco cruzado | Quando o som de um sensor é recebido pelo outro. O firmware evita disparando os dois em momentos diferentes. |
| Divisor de tensão | Dois resistores (1 kΩ e 2 kΩ) que baixam o sinal de 5 V do ECHO para cerca de 3,3 V, o limite da ESP32. |
| MV50 | Módulo com motor de vibração, transistor e diodo. Recebe só o sinal PWM. |
| PWM / LEDC | Sinal liga-desliga muito rápido. A fração do tempo ligado define a força do motor. LEDC é o periférico da ESP32 que gera esse sinal. |
| MPU-6050 | Acelerômetro e giroscópio. Mede aceleração em g e rotação para detectar queda, batida e inclinação. |
| g | Unidade de aceleração. Parado, o sensor mede cerca de 1 g (a gravidade). |
| I²C | Barramento de dois fios (SDA e SCL) usado pelo MPU-6050. |
| UART | Comunicação serial por dois fios (TX e RX), usada pelo GPS e pelo cabo USB. |
| NEO-6M | Módulo GPS. Envia a posição como texto NMEA. |
| NMEA | Formato de texto das frases do GPS (posição, satélites, precisão). |
| HDOP | Indicador de precisão do GPS: quanto menor, melhor. O firmware estima a precisão em metros como HDOP × 5. |
| Fix | Momento em que o GPS tem satélites suficientes para calcular a posição. |
| ADC | Conversor analógico-digital. Lê a posição do potenciômetro (e, no futuro, a tensão da bateria). |
| Pull-up | Resistor interno que mantém o pino do botão em nível alto até ele ser apertado. |
| Brownout | Reinício da ESP32 por queda de tensão. O capacitor de 100 µF dos motores evita isso. |

**Firmware**

| Termo | O que é |
|---|---|
| FreeRTOS | Sistema operacional de tempo real. Divide o firmware em tarefas que rodam em paralelo. |
| Task (tarefa) | Cada rotina do FreeRTOS com período e prioridade próprios (sensores, vibração, IMU, GPS, botão, LED, rede). |
| Mutex, fila e semáforo | Mecanismos do FreeRTOS para proteger dados compartilhados, passar eventos entre tarefas e acordar uma tarefa a partir de uma interrupção. |
| ISR | Rotina de interrupção: o código que roda no instante em que o botão é apertado. |
| EMA | Média móvel exponencial. Suaviza a leitura dos ultrassônicos. |
| TTC | Tempo até o impacto: distância dividida pela velocidade de aproximação. TTC ≤ 1,5 s gera quase colisão. |
| Histerese | Folga entre ligar e desligar um aviso, para ele não ficar piscando no limite. |
| Linguagem háptica | Os 7 padrões de vibração com significado: obstáculo parado, aproximação, aproximação rápida, pré-alerta, batimento, confirmação e localizar. |
| Pré-alerta | Os 5 s entre detectar uma queda ou batida e avisar a família. Um clique cancela ("Estou bem"). |
| Calibração assistida | 30 s andando para ajustar o limite de batida ao passo da pessoa e a histerese ao ruído dos sensores. |
| Welford | Método para calcular média e desvio padrão sem guardar todas as amostras. Usado na calibração. |
| NVS | Memória não volátil da ESP32. Guarda rede Wi-Fi, servidor e calibração entre reinícios. |
| Modem-sleep | Modo de economia do Wi-Fi da ESP32. O colete entra nele depois de 2 min parado. |
| Portal cativo | Rede Wi-Fi própria do colete (`EchoMap-node1`) com uma página para escolher a rede da casa pelo celular. |
| Servidor `auto` | O colete ouve o anúncio que o painel faz na rede (UDP 47801) e se conecta sozinho ao computador certo. |
| Host test | Teste da lógica do firmware compilado com `g++` e rodado no PC, sem a placa. |

**Comunicação e servidor**

| Termo | O que é |
|---|---|
| MQTT | Protocolo leve de mensagens: o colete publica em tópicos e o servidor assina. |
| Broker | O "correio" do MQTT. O EchoMap usa o Aedes, embutido no próprio servidor (porta 1883). |
| Tópico | Endereço de uma mensagem, no formato `echomap/<id>/<canal>` (telemetry, events, location, imu, status, cmd...). |
| Telemetria | Leituras contínuas: distâncias, vibração, modo e limiar, 5 vezes por segundo. |
| WebSocket | Conexão aberta entre o painel e o servidor que entrega cada leitura em tempo real. |
| API REST | Endereços `/api/...` para consultar o histórico e mandar comandos. |
| SQLite | Banco de dados em um arquivo (`data/echomap.db`) com leituras, ocorrências, zonas, usuários e sessões. |
| Hub | Parte do servidor (`hub.js`) que recebe as mensagens, aplica as regras e gera as ocorrências. |
| Descoberta UDP | Anúncio que o servidor faz na rede local para o colete achar o IP sozinho. |
| `.env` | Arquivo de configuração local com senhas e chaves. Nunca vai para o git; o modelo é o `.env.example`. |
| PlatformIO | Ambiente de desenvolvimento para microcontroladores, usado para compilar e gravar o firmware da ESP32.        |
| Leaflet    | Biblioteca JavaScript que desenha o mapa interativo do painel.                                                 |
| OpenStreetMap | Mapa colaborativo aberto, usado como fundo padrão do Mapa. A CARTO é a alternativa, com chave gratuita.     |
| `wss://`   | WebSocket sobre HTTPS. É como a ponte local envia dados para a nuvem pela porta 443.                           |

**Ocorrências e mapa**

| Termo | O que é |
|---|---|
| Ocorrência | Qualquer evento registrado: quase colisão, queda, batida, SOS, saída de zona, âncora, dispositivo offline. |
| `NEAR_MISS` | Quase colisão: impacto previsto em até 1,5 s ou obstáculo a menos de 25 cm. |
| `FALL` / `IMPACT` | Queda (queda livre, pancada e ficou deitado) e batida forte (pancada sem queda). |
| `CRASH` / SOS | Pedido de ajuda: botão segurado por 1,5 s. |
| `DISMISSED` | Queda ou batida cancelada pela própria pessoa no "Estou bem". |
| Ciente | Marcação do responsável de que viu a ocorrência. |
| Zona segura | Círculo no mapa (centro e raio). Sair dele gera alerta. Também chamada de geofence. |
| Âncora rápida | Zona segura temporária (100 m por 4 h) criada onde a pessoa está, com 2 cliques no botão ou pelo painel. |
| Assinatura de Wi-Fi | As 3 redes mais fortes (BSSID e sinal) que o colete vê. Serve para reconhecer um local interno sem GPS. |
| BSSID | Identificador único de um roteador Wi-Fi. |
| Área crítica (hotspot) | Trecho de rua onde as quase colisões e batidas se repetem. |
| Geohash | Código que divide o mapa em células. Precisão 8 dá trechos de cerca de 19 × 38 m. |
| Risco (`risk_score`) | Nota de 0 a 100 de cada área crítica: frequência, gravidade, distância e quão recente. |
| Mapa de calor | Camada contínua do Mapa, mais quente onde o risco é maior. |
| GeoJSON | Formato aberto de dados geográficos, lido por SIGs e pela maioria dos sistemas de mapas. |

**Nuvem e segurança**

| Termo | O que é |
|---|---|
| EC2 | Máquina virtual da AWS onde roda a versão na nuvem. |
| Learner Lab | Ambiente da AWS Academy usado pela disciplina. Pausa sozinho e tem crédito limitado. |
| Dual-stack | Servidor que atende em IPv4 e IPv6 ao mesmo tempo. |
| Caddy | Servidor web na frente do painel. Obtém e renova o certificado HTTPS sozinho. |
| sslip.io | Serviço de nomes que transforma um IP num endereço (ex.: `184-73-165-165.sslip.io`), permitindo HTTPS sem comprar domínio. |
| Ponte para a nuvem | Parte do servidor local que copia leituras e ocorrências para a EC2, com fila quando a internet cai. |
| Failover | O painel local continua funcionando quando a nuvem cai. |
| S3 | Armazenamento de arquivos da AWS, usado para a cópia das áreas críticas. |
| scrypt | Algoritmo de hash de senha, lento de propósito para dificultar ataques. |
| Papel (Admin / Visualizador) | Nível de acesso de cada usuário do painel. |
| Modo demonstração | Opção que deixa as telas visíveis sem login, para apresentações. |
| CI | Integração contínua: os testes rodam sozinhos no GitHub a cada envio. |

**Mecânica**

| Termo | O que é |
|---|---|
| build123d | Biblioteca Python para modelar peças 3D por código. |
| STL / STEP | Formatos 3D: STL vai para o fatiador da impressora, STEP abre em programas de CAD. |
| Snap-fit | Encaixe por pressão com um gancho flexível, sem parafuso. |
| Balanço | Parte da peça impressa "no ar", sem nada embaixo. Acima de 45° precisa de suporte; os cases evitam isso. |

## Equipe

Grupo 19:

| Integrante |
|---|
| Amanda Montarroios |
| Bruno Assunção |
| Carlos Espósito |
| Fabiana Souza Leão |
| Felipe Marques |
| Jerônimo Barbosa (representante) |
| Mateus Ribeiro |

Professores: Bella Nunes e Jymmy Barreto.

**Tecnologias:** ESP32 · FreeRTOS · C++ (Arduino/PlatformIO) · MQTT (PubSubClient, Aedes) · Node.js · Express · WebSocket · SQLite · HTML/CSS/JS · Leaflet · Docker · Caddy · AWS (EC2, S3, SES) · build123d
