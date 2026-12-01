void setup() {
  Serial.begin(115200);

  pinMode(PIN_TRIG_L, OUTPUT);
  pinMode(PIN_ECHO_L, INPUT);
  pinMode(PIN_TRIG_R, OUTPUT);
  pinMode(PIN_ECHO_R, INPUT);
  pinMode(PIN_BUTTON, INPUT_PULLUP);
  pinMode(PIN_RGB_R, OUTPUT);
  pinMode(PIN_RGB_G, OUTPUT);
  pinMode(PIN_RGB_B, OUTPUT);

  motorSetup();
  /* remove a chave "actuator" do firmware antigo (escolha de atuador), se ainda estiver na NVS */
  Preferences prefs;
  if (prefs.begin(CFG_NAMESPACE, false)) {
    if (prefs.isKey("actuator")) prefs.remove("actuator");
    prefs.end();
  }
  loadCalibration();

  stateMutex = xSemaphoreCreateMutex();
  eventQueue = xQueueCreate(10, sizeof(AppEvent));
  hapticQueue = xQueueCreate(8, sizeof(HapticRequest));
  buttonSemaphore = xSemaphoreCreateBinary();

  if (stateMutex == NULL || eventQueue == NULL || buttonSemaphore == NULL || hapticQueue == NULL) {
    Serial.println("[ERRO] Falha ao criar primitivos do FreeRTOS.");
    while (true) delay(1000);
  }

  /* segurar o botao ao ligar (2 s) abre o portal de Wi-Fi; o LED fica azul enquanto segura */
  if (digitalRead(PIN_BUTTON) == LOW) {
    setRGB(0, 0, 1);
    uint32_t start = millis();
    while (digitalRead(PIN_BUTTON) == LOW && millis() - start < PORTAL_BUTTON_HOLD_MS) delay(10);
    bootPortalRequested = millis() - start >= PORTAL_BUTTON_HOLD_MS;
    while (digitalRead(PIN_BUTTON) == LOW) delay(10); /* espera soltar para nao virar troca de modo */
    setRGB(0, 0, 0);
  }

  attachInterrupt(digitalPinToInterrupt(PIN_BUTTON), buttonISR, FALLING);

  /* watchdog: com panic = true a placa reinicia quando uma tarefa inscrita para de responder */
  if (esp_reset_reason() == ESP_RST_TASK_WDT) Serial.println("[APP] Reiniciado pelo watchdog: uma tarefa travou.");
  esp_task_wdt_init(TASK_WDT_TIMEOUT_S, true);

  /* Core 1: leitura de sensores e atuacao (timing critico, longe do Wi-Fi) */
  xTaskCreatePinnedToCore(TaskSensors, "TaskSensors", 3072, NULL, 2, &sensorTaskHandle, 1);
  xTaskCreatePinnedToCore(TaskStatusLed, "TaskStatusLed", 3072, NULL, 1, NULL, 1);
  xTaskCreatePinnedToCore(TaskHaptic, "TaskHaptic", 3072, NULL, 1, NULL, 1);

  /* Core 0: botao, IMU, GPS e comunicacao (serial/MQTT).
     A IMU fica no core 0 para nao interromper o pulseIn() dos HC-SR04 no core 1. */
  xTaskCreatePinnedToCore(TaskButton, "TaskButton", 2048, NULL, 2, NULL, 0);
#if ENABLE_IMU
  xTaskCreatePinnedToCore(TaskImu, "TaskImu", 4096, NULL, 3, NULL, 0);
#endif
#if ENABLE_GPS
  xTaskCreatePinnedToCore(TaskGps, "TaskGps", 3072, NULL, 1, NULL, 0);
#endif
  xTaskCreatePinnedToCore(TaskComms, "TaskComms", 8192, NULL, 1, NULL, 0); /* 8 KB: portal web usa String */

  Serial.printf("[APP] EchoMap fw %s iniciado: RGB + 2 motores de vibracao%s%s%s.\n", FW_VERSION,
                ENABLE_GPS ? " + GPS" : "", ENABLE_IMU ? " + MPU-6050" : "", ENABLE_MQTT ? " + MQTT" : "");
}

void loop() {
  vTaskDelay(pdMS_TO_TICKS(1000));
}
