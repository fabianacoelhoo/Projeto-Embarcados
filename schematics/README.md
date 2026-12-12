# Esquemático – nó principal

![Diagrama de ligações](diagrama-ligacoes.png)

Diagrama de ligações do **ESP32 DevKit de 38 pinos**, gerado por [`gerar_diagrama.py`](gerar_diagrama.py), que lê os `#define PIN_*` de [`esp32-esp8266/no-principal/include/config.h`](../esp32-esp8266/no-principal/include/config.h). Mostra apenas o que está configurado no firmware atual (2.1, **sem potenciômetro**).

- `diagrama-ligacoes.svg`: vetorial, para editar ou ampliar
- `diagrama-ligacoes.png`: imagem para relatórios
- Para gerar de novo depois de mudar um pino: `python schematics/gerar_diagrama.py` e `rsvg-convert -w 1760 schematics/diagrama-ligacoes.svg -o schematics/diagrama-ligacoes.png`. No Windows sem `rsvg-convert`, o Edge faz o PNG: `msedge --headless=new --window-size=1760,1330 --screenshot=<pasta>\diagrama-ligacoes.png file:///<pasta>/diagrama-ligacoes.svg`

## Placa

Confirmada com `esptool.py flash_id` em 26/11/2026:

| Item | Valor |
|---|---|
| Placa | ESP32 DevKit de **38 pinos** (19 de cada lado), USB-C, botões BOOT e EN |
| Chip | **ESP32-D0WD-V3**, revisão v3.1, dual core 240 MHz, Wi-Fi + Bluetooth |
| Módulo | ESP32-WROOM-32E (o D0WD-V3 é o chip dessa linha; confira a serigrafia do módulo de metal) |
| Flash | **4 MB** (fabricante 0x68, Boya), alimentada em 3,3 V |
| Cristal | 40 MHz |
| USB-serial | CP2102 (driver Silicon Labs no Windows) |
| PlatformIO | `board = esp32dev` (genérica, serve para essa placa) |

Pinos que **não** podem ser usados: GPIO 6 a 11 (ligados à flash). GPIO 12 deve ficar livre ou em LOW no boot (ele define a tensão da flash). GPIO 0, 2, 5 e 15 também participam do boot, então só use com cuidado. Livre e seguro para o futuro: GPIO 32. O GPIO 34 (só entrada, ADC1) fica reservado para medir a bateria, e o GPIO 35, que era do potenciômetro, agora recebe o A0 do sensor IR.

## Montagem na protoboard

![Montagem física](../docs/img/montagem-protoboard.jpg)

## Tabela de pinos

| Componente | Pino do componente | ESP32 | Observação |
|---|---|---|---|
| HC-SR04 esquerdo | VCC / GND | VIN (5 V) / GND | |
| | TRIG | GPIO 18 | |
| | ECHO | GPIO 19 | divisor: ECHO → 1 kΩ → GPIO 19 → 2 kΩ → GND (5 V → 3,3 V) |
| HC-SR04 direito | VCC / GND | VIN (5 V) / GND | |
| | TRIG | GPIO 25 | |
| | ECHO | GPIO 33 | divisor 1 kΩ / 2 kΩ igual ao esquerdo |
| Sensor IR MH-sensor-series (no lugar do botão) | VCC / GND | **3V3** / GND | no 5V o D0 sai com 5 V e o GPIO não aguenta |
| | D0 | GPIO 4 | LOW com a mão perto; pull-up interno, interrupção na borda de descida |
| | A0 | GPIO 35 | ADC1, só entrada; só diagnóstico do alcance |
| LED RGB 5 mm (catodo comum) | R / G / B | GPIO 21 / 22 / 23 | 220–330 Ω em cada cor; comum no GND |
| Motor de vibração MV50 esquerdo | IN / VCC / GND | GPIO 13 / 5V (VIN) / GND | PWM LEDC canal 0, 20 kHz |
| Motor de vibração MV50 direito | IN / VCC / GND | GPIO 14 / 5V (VIN) / GND | PWM LEDC canal 2, 20 kHz |
| GPS NEO-6M (GY-GPS6MV2) | VCC / GND | 3V3 / GND | |
| | TX | GPIO 16 (RX2) | UART2 a 9600 baud |
| | RX | GPIO 17 (TX2) | opcional (só para configurar o módulo) |
| MPU-6050 (GY-521) | VCC / GND | 3V3 / GND | |
| | SDA / SCL | GPIO 26 / GPIO 27 | I²C a 400 kHz; os pinos padrão 21/22 estão com o LED RGB |
| | AD0 | GND | endereço 0x68 |

Todos os GND estão ligados ao mesmo terra. GPIO 34 fica reservado para medir a bateria (divisor ainda não montado) e GPIO 32 está livre.

## Remontagem sem potenciômetro e com sensor IR (firmware 2.1)

O potenciômetro saiu do projeto, e o botão foi trocado por um sensor infravermelho de aproximação (MH-sensor-series). A distância de aviso agora é fixa em **120 cm** (`ALERT_START_CM` no `config.h`) e vale para a vibração e para a cor do LED. Os gestos que eram cliques no botão agora são feitos passando a mão na frente do sensor. Para remontar a partir da versão com potenciômetro e botão:

1. Desligue o USB.
2. Tire o potenciômetro WH148 e os 3 fios dele: cursor no GPIO 35, extremos no 3V3 e no GND.
3. Tire o push-button e os 2 fios dele (GPIO 4 e GND).
4. Ligue o sensor IR:
   - `VCC` → **3V3** (não no 5V);
   - `GND` → GND comum;
   - `D0` → GPIO 4 (onde estava o botão);
   - `A0` → GPIO 35 (onde estava o cursor do potenciômetro).
5. Confira se o 3V3 continua indo para o GPS e para o MPU-6050. Se o potenciômetro fazia a ponte do 3V3 na protoboard, ligue o 3V3 direto a esses módulos.
6. Os demais componentes não mudam de pino (tabela acima).
7. Grave o firmware 2.1 (`pio run -t upload` em `esp32-esp8266/no-principal`). Na Serial, a telemetria sai com `"thr":120` e sem o campo `pot`.
8. Ajuste o alcance no trimpot azul do sensor para uns 3–5 cm: o LED do módulo deve acender só com a mão bem perto. Digite `sensores` na Serial para ver o estado do D0 e a tensão do A0.

Gestos: 1 = troca o modo · 2 = âncora rápida · 3 = portal de Wi-Fi · mão parada 3 s = SOS · 1 no pré-alerta = "Estou bem". Mantenha a frente do sensor livre (tecido por cima conta como mão parada) e fora do sol direto, que atrapalha sensores infravermelhos.

O case central impresso ([`hardware/cad`](../hardware/cad/)) ainda é o da versão com potenciômetro e botão: o furo do potenciômetro fica vazio (dá para tampar com fita ou um tampão de 7 mm) e o sensor IR ainda não tem encaixe, então precisa ficar com a frente para fora do case.

### Motores de vibração (2× módulo MV50)

Os avisos no corpo saem só pelos dois módulos MV50 (desde o firmware 2.0). Cada módulo já tem o transistor que liga o motor e o diodo de proteção, então o GPIO só manda o sinal PWM e não precisa de nenhum componente extra para funcionar.

**Como ligar:**

1. **MV50 esquerdo:** `IN` → GPIO 13 · `VCC` → trilho de 5V (pino 5V/VIN da placa) · `GND` → GND comum.
2. **MV50 direito:** `IN` → GPIO 14 · `VCC` → 5V · `GND` → GND comum.
3. **Capacitor de 100 µF** (eletrolítico, 10 V ou mais) entre o trilho de 5V e o GND, perto dos motores: segura o pico de corrente na partida do motor e evita que a ESP32 reinicie (brownout). Respeite a polaridade (listra = negativo no GND).
4. *(Opcional)* **Resistor de 10 kΩ** de cada `IN` para o GND: mantém o motor parado nos primeiros milissegundos do boot, antes de o firmware configurar o PWM.

Ligue o `VCC` dos MV50 no **5V, não no 3V3**: cada motor puxa uns 60–100 mA na partida e o regulador de 3,3 V da placa já alimenta o Wi-Fi, o GPS e o MPU-6050. O sinal de 3,3 V do GPIO basta para o transistor do módulo.

| | Valor |
|---|---|
| Pinos | GPIO 13 (esquerdo) e GPIO 14 (direito), `PIN_MOTOR_L` / `PIN_MOTOR_R` no `config.h` |
| PWM | 20 kHz (`MOTOR_PWM_HZ`, fora do audível), 10 bits, canais LEDC 0 e 2 |
| Intensidade | 0..1 da linguagem háptica vira 35–100% de duty (`MOTOR_MIN_DUTY`: abaixo disso o motor não gira) |
| Teste | painel → **Dispositivo → Avisos no corpo → Tocar** em cada padrão, ou `vibrar <padrão>` na Serial; `vibrar localizar esq` / `vibrar localizar dir` toca só num motor |

**Um motor parou (ex.: o direito)?** No uso normal, cada motor só vibra pelo ultrassônico do **seu** lado. Então "motor direito parado" pode ser o motor ou o HC-SR04 direito. Siga a ordem:

1. Na Serial, digite `vibrar localizar dir`.
   - Se vibrar, o motor está bom e o problema é o HC-SR04 direito: digite `sensores` para testar o ultrassônico (TRIG 25, ECHO 33 com divisor).
   - Se não vibrar, siga para o passo 2.
2. Digite `vibrar localizar esq` para confirmar que o esquerdo funciona.
3. Desligue o USB e **troque só os fios IN** dos dois MV50 entre si (o IN do direito no GPIO 13, o do esquerdo no GPIO 14). Ligue e repita `vibrar localizar dir`.
   - Se agora o motor **esquerdo** não vibra, o defeito ficou no GPIO 14 ou no fio até ele. Confira se o fio não está no GPIO 12, que fica logo ao lado.
   - Se o motor **direito** continua sem vibrar, o defeito está no módulo direito ou nos fios dele (VCC no 5V, GND).
4. Com um multímetro no módulo direito, meça entre VCC e GND: tem que dar ~5 V. Sem 5 V, é fio solto na trilha de 5V da protoboard.
5. Confira o capacitor de 100 µF: se ele estiver invertido ou em curto, o 5V cai quando o motor parte.

Na mecânica 3D ([`hardware/cad`](../hardware/cad/)), cada MV50 fica na metade interna do suporte "farol", encostado no peito, do mesmo lado do seu HC-SR04.
