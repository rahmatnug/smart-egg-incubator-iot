/*
 * SMART EGG INCUBATOR - ESP32 FIRMWARE v2.0
 * Project: smart-egg-incubator
 * Hardware: ESP32 DevKit v4, DHT22, LDR Photoresistor, PIR HC-SR501,
 *           Relay 1, Kipas Pendingin DC, Servo MG90S, Buzzer Alarm,
 *           LED Alarm Merah, LCD 16x2 I2C (0x27).
 * Protocol: MQTT via EMQX (broker.emqx.io:1883) with LWT support.
 * Architecture: Non-blocking millis() without delay() in loop().
 *
 * FITUR v2.0:
 *  - Kontrol iklim hysteresis (37.0°C / 38.0°C-38.5°C / >38.5°C)
 *  - Servo 3 posisi: Tengah(90°) -> Kiri(45°) -> Tengah(90°) -> Kanan(135°)
 *  - Keamanan pintu via LDR (ADC > 2500 = pintu terbuka)
 *  - Deteksi penetasan anak ayam via PIR HC-SR501 (GPIO 27)
 */

#include <WiFi.h>
#include <PubSubClient.h>
#include <ArduinoJson.h>
#include <DHT.h>
#include <ESP32Servo.h>
#include <LiquidCrystal_I2C.h>
#include <Wire.h>

// ================= PIN DEFINITIONS =================
#define PIN_DHT          15  // DHT22 Data
#define PIN_LDR          34  // Analog input AO (ESP32 ADC1_CH6) - Keamanan Pintu
#define PIN_PIR          27  // PIR HC-SR501 OUT - Deteksi Penetasan
#define PIN_RELAY        26  // Relay Pemanas Lampu
#define PIN_FAN          14  // Kipas Pendingin DC (LED Biru)
#define PIN_SERVO        13  // Servo MG90S Pemutar Rak Telur
#define PIN_BUZZER       19  // Buzzer Alarm (1000 Hz)
#define PIN_ALARM_LED    25  // LED Alarm Merah
#define PIN_I2C_SDA      21  // LCD I2C SDA
#define PIN_I2C_SCL      22  // LCD I2C SCL

// ================= CONFIGURATION & CONSTANTS =================
#define DHTTYPE          DHT22

// Threshold Suhu - Hysteresis Control
#define TEMP_HEATER_ON   37.0f     // Pemanas ON jika suhu < 37.0°C
#define TEMP_SAFE_LOW    38.0f     // Zona aman bawah (Pemanas OFF, Kipas OFF)
#define TEMP_SAFE_HIGH   38.5f     // Zona aman atas / batas kipas ON
#define TEMP_CRIT_LOW    35.0f     // Batas kritis suhu terlalu dingin (°C)
#define TEMP_CRIT_HIGH   40.0f     // Batas kritis suhu terlalu panas (°C)

// Threshold Kelembapan
#define HUM_MIN_IDEAL    50.0f     // Kelembapan minimal ideal (%)
#define HUM_MAX_IDEAL    60.0f     // Kelembapan maksimal ideal (%)

// Threshold LDR - Keamanan Pintu
#define LDR_DOOR_OPEN_THRESH  2500  // ADC > 2500 = cahaya luar masuk (pintu terbuka)

// Servo 3 Posisi
#define SERVO_POS_LEFT    45   // Kiri
#define SERVO_POS_CENTER  90   // Tengah
#define SERVO_POS_RIGHT  135   // Kanan

// Interval Timer (Non-blocking)
// Mode simulasi Wokwi: 10 detik. Mode asli: 3 jam = 10800000 ms
#define SERVO_INTERVAL_SIM   10000      // 10 detik untuk simulasi
// #define SERVO_INTERVAL_REAL  10800000  // 3 jam untuk mode produksi asli

// WiFi & MQTT Credentials
const char* WIFI_SSID     = "Wokwi-GUEST";
const char* WIFI_PASS     = "";
const char* MQTT_BROKER   = "broker.emqx.io";
const int   MQTT_PORT     = 1883;

// MQTT Topics
const char* TOPIC_STATUS    = "incubator/esp32-01/status";
const char* TOPIC_TELEMETRY = "incubator/esp32-01/telemetry";
const char* TOPIC_COMMAND   = "incubator/esp32-01/command";
const char* DEVICE_ID       = "incubator-esp32-01";

// ================= OBJECT INSTANCES =================
DHT dht(PIN_DHT, DHTTYPE);
LiquidCrystal_I2C lcd(0x27, 16, 2);
Servo trayServo;
WiFiClient espClient;
PubSubClient mqttClient(espClient);

// ================= SYSTEM STATES =================
String currentMode = "AUTO";       // AUTO or MANUAL
float currentTemp = 37.8f;
float currentHumidity = 55.0f;
int currentLdr = 420;
bool currentPirMotion = false;

bool heaterRelayState = false;
bool coolingFanState = false;
int servoAngle = SERVO_POS_CENTER;
String servoPosition = "TENGAH";   // KIRI / TENGAH / KANAN
bool buzzerAlarmState = false;

bool systemAlarmActive = false;
bool alarmMuted = false;
bool doorOpen = false;             // Keamanan pintu (LDR > 2500)
bool chickHatched = false;         // Deteksi penetasan (PIR, bertahan hingga reset)
bool sensorError = false;
String systemState = "OPTIMAL";

// Servo 3-posisi: urutan siklus Tengah->Kiri->Tengah->Kanan
int servoSequence[] = { SERVO_POS_CENTER, SERVO_POS_LEFT, SERVO_POS_CENTER, SERVO_POS_RIGHT };
int servoSeqIndex = 0;
const int SERVO_SEQ_LENGTH = 4;

// ================= NON-BLOCKING TIMERS =================
unsigned long lastSensorReadTime = 0;
const unsigned long SENSOR_INTERVAL = 2000;    // Baca sensor tiap 2 detik

unsigned long lastTelemetryTime = 0;
const unsigned long TELEMETRY_INTERVAL = 2000; // Kirim MQTT tiap 2 detik

unsigned long lastServoTurnTime = 0;
const unsigned long SERVO_INTERVAL = SERVO_INTERVAL_SIM;

unsigned long lastLcdUpdateTime = 0;
const unsigned long LCD_INTERVAL = 1000;       // Refresh LCD tiap 1 detik

unsigned long lastMqttRetryTime = 0;
const unsigned long MQTT_RETRY_INTERVAL = 5000;

unsigned long lastAlarmBlinkTime = 0;
bool alarmBlinkState = false;

// ================= FORWARD DECLARATIONS =================
void readSensors();
void controlSystem();
void updateActuators();
void publishTelemetry();
void updateLcd();
void handleMqttConnection();
void mqttCallback(char* topic, byte* payload, unsigned int length);
void advanceServo();
String getServoPositionName(int angle);

// ================= SETUP =================
void setup() {
  Serial.begin(115200);
  Serial.println(F("\n========================================"));
  Serial.println(F("  SMART EGG INCUBATOR v2.0 - ESP32 BOOT "));
  Serial.println(F("========================================"));

  // Inisialisasi GPIO
  pinMode(PIN_RELAY, OUTPUT);
  pinMode(PIN_FAN, OUTPUT);
  pinMode(PIN_BUZZER, OUTPUT);
  pinMode(PIN_ALARM_LED, OUTPUT);
  pinMode(PIN_LDR, INPUT);
  pinMode(PIN_PIR, INPUT);

  digitalWrite(PIN_RELAY, LOW);
  digitalWrite(PIN_FAN, LOW);
  digitalWrite(PIN_ALARM_LED, LOW);
  noTone(PIN_BUZZER);

  // Inisialisasi I2C & LCD
  Wire.begin(PIN_I2C_SDA, PIN_I2C_SCL);
  lcd.init();
  lcd.backlight();
  lcd.clear();
  lcd.setCursor(0, 0);
  lcd.print("EGG INCUBATOR");
  lcd.setCursor(0, 1);
  lcd.print("v2.0 Booting...");

  // Inisialisasi DHT22
  dht.begin();

  // Inisialisasi Servo
  ESP32PWM::allocateTimer(0);
  ESP32PWM::allocateTimer(1);
  ESP32PWM::allocateTimer(2);
  ESP32PWM::allocateTimer(3);
  trayServo.setPeriodHertz(50);
  trayServo.attach(PIN_SERVO, 500, 2400);
  trayServo.write(servoAngle);

  // Inisialisasi WiFi
  Serial.print(F("Connecting to WiFi: "));
  Serial.println(WIFI_SSID);
  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASS);

  // Konfigurasi MQTT
  mqttClient.setServer(MQTT_BROKER, MQTT_PORT);
  mqttClient.setCallback(mqttCallback);
  mqttClient.setBufferSize(512);

  lcd.setCursor(0, 1);
  lcd.print("WiFi connecting.");
  Serial.println(F("Setup completed. Entering non-blocking loop..."));
}

// ================= MAIN LOOP =================
void loop() {
  unsigned long currentMillis = millis();

  // 1. Kelola Koneksi WiFi & MQTT secara non-blocking
  handleMqttConnection();

  // 2. Baca Sensor Periodik (tiap 2 detik)
  if (currentMillis - lastSensorReadTime >= SENSOR_INTERVAL) {
    lastSensorReadTime = currentMillis;
    readSensors();
    controlSystem();
  }

  // 3. Putar Servo Periodik Otomatis (tiap 10 detik simulasi / 3 jam asli)
  if (currentMode == "AUTO") {
    if (currentMillis - lastServoTurnTime >= SERVO_INTERVAL) {
      lastServoTurnTime = currentMillis;
      advanceServo();
    }
  }

  // 4. Update Alarm Blink (non-blocking) jika alarm aktif
  if (systemAlarmActive) {
    if (currentMillis - lastAlarmBlinkTime >= 500) {
      lastAlarmBlinkTime = currentMillis;
      alarmBlinkState = !alarmBlinkState;
      digitalWrite(PIN_ALARM_LED, alarmBlinkState ? HIGH : LOW);
    }
    if (!alarmMuted) {
      tone(PIN_BUZZER, 1000);
      buzzerAlarmState = true;
    } else {
      noTone(PIN_BUZZER);
      buzzerAlarmState = false;
    }
  } else {
    digitalWrite(PIN_ALARM_LED, LOW);
    noTone(PIN_BUZZER);
    buzzerAlarmState = false;
  }

  // 5. Kirim Telemetri MQTT (tiap 2 detik)
  if (currentMillis - lastTelemetryTime >= TELEMETRY_INTERVAL) {
    lastTelemetryTime = currentMillis;
    if (mqttClient.connected()) {
      publishTelemetry();
    }
  }

  // 6. Refresh LCD 16x2 (tiap 1 detik)
  if (currentMillis - lastLcdUpdateTime >= LCD_INTERVAL) {
    lastLcdUpdateTime = currentMillis;
    updateLcd();
  }
}

// ================= SERVO 3 POSISI =================
void advanceServo() {
  servoSeqIndex = (servoSeqIndex + 1) % SERVO_SEQ_LENGTH;
  servoAngle = servoSequence[servoSeqIndex];
  servoPosition = getServoPositionName(servoAngle);
  trayServo.write(servoAngle);
  Serial.printf("[SERVO AUTO] Rak berputar ke: %s (%d deg)\n", servoPosition.c_str(), servoAngle);
}

String getServoPositionName(int angle) {
  if (angle == SERVO_POS_LEFT) return "KIRI";
  if (angle == SERVO_POS_RIGHT) return "KANAN";
  return "TENGAH";
}

// ================= READING SENSORS =================
void readSensors() {
  float t = dht.readTemperature();
  float h = dht.readHumidity();
  int ldr = analogRead(PIN_LDR);
  bool pir = digitalRead(PIN_PIR) == HIGH;

  if (isnan(t) || isnan(h)) {
    sensorError = true;
    Serial.println(F("[ERROR] Gagal membaca sensor DHT22!"));
  } else {
    sensorError = false;
    currentTemp = t;
    currentHumidity = h;
  }
  currentLdr = ldr;
  currentPirMotion = pir;

  // Deteksi Pintu Terbuka (LDR > 2500 = cahaya luar masuk)
  doorOpen = (currentLdr > LDR_DOOR_OPEN_THRESH);

  // Deteksi Penetasan Anak Ayam (PIR HIGH = gerakan terdeteksi)
  // Status bertahan (latch) hingga di-reset dari dashboard via RESET_HATCH
  if (pir && !chickHatched) {
    chickHatched = true;
    Serial.println(F("[PIR] Gerakan terdeteksi! Anak ayam kemungkinan menetas!"));
  }
}

// ================= CONTROL LOGIC (HYSTERESIS) =================
void controlSystem() {
  // Evaluasi Keamanan Pintu & Penetasan -> Alarm
  bool doorAlarm = doorOpen;
  bool tempCritical = (!sensorError && (currentTemp <= TEMP_CRIT_LOW || currentTemp >= TEMP_CRIT_HIGH));

  if (sensorError || doorAlarm || tempCritical) {
    systemState = "CRITICAL";
    systemAlarmActive = true;
  } else {
    systemAlarmActive = false;
    alarmMuted = false; // Reset status mute saat kondisi kembali aman

    // Evaluasi Status Suhu dengan Hysteresis
    if (currentTemp < TEMP_HEATER_ON) {
      systemState = "HEATING";
    } else if (currentTemp >= TEMP_SAFE_LOW && currentTemp <= TEMP_SAFE_HIGH) {
      systemState = "OPTIMAL";
    } else if (currentTemp > TEMP_SAFE_HIGH) {
      systemState = "COOLING";
    } else {
      // Zona antara 37.0 - 38.0: transisi, pemanas boleh mati, kipas mati
      systemState = "OPTIMAL";
    }
  }

  // Kontrol Aktuator Otomatis (hanya berlaku pada mode AUTO)
  if (currentMode == "AUTO") {
    if (sensorError) {
      heaterRelayState = false;
      coolingFanState = false;
    } else if (currentTemp < TEMP_HEATER_ON) {
      // Suhu < 37.0°C -> Heater ON, Kipas OFF
      heaterRelayState = true;
      coolingFanState = false;
    } else if (currentTemp > TEMP_SAFE_HIGH) {
      // Suhu > 38.5°C -> Heater OFF, Kipas ON
      heaterRelayState = false;
      coolingFanState = true;
    } else {
      // Suhu 37.0 - 38.5°C -> Heater OFF, Kipas OFF (zona aman)
      heaterRelayState = false;
      coolingFanState = false;
    }
    updateActuators();
  }
}

// ================= UPDATE ACTUATORS =================
void updateActuators() {
  digitalWrite(PIN_RELAY, heaterRelayState ? HIGH : LOW);
  digitalWrite(PIN_FAN, coolingFanState ? HIGH : LOW);
}

// ================= MQTT TELEMETRY =================
void publishTelemetry() {
  StaticJsonDocument<512> doc;

  doc["device_id"] = DEVICE_ID;
  doc["mode"] = currentMode;

  JsonObject sensors = doc.createNestedObject("sensors");
  sensors["temperature"] = serialized(String(currentTemp, 1));
  sensors["humidity"] = serialized(String(currentHumidity, 1));
  sensors["ldr_raw"] = currentLdr;
  sensors["pir_motion"] = currentPirMotion;

  JsonObject actuators = doc.createNestedObject("actuators");
  actuators["heater_relay"] = heaterRelayState;
  actuators["cooling_fan"] = coolingFanState;
  actuators["servo_angle"] = servoAngle;
  actuators["servo_position"] = servoPosition;
  actuators["buzzer_alarm"] = buzzerAlarmState;

  JsonObject diagnostics = doc.createNestedObject("diagnostics");
  diagnostics["system_state"] = systemState;
  diagnostics["door_open"] = doorOpen;
  diagnostics["chick_hatched"] = chickHatched;
  diagnostics["sensor_error"] = sensorError;

  char buffer[512];
  size_t n = serializeJson(doc, buffer);
  mqttClient.publish(TOPIC_TELEMETRY, buffer, n);
}

// ================= UPDATE LCD =================
void updateLcd() {
  char line0[17];
  char line1[17];

  // Prioritas tampilan LCD
  if (chickHatched) {
    // Tampilkan info penetasan
    snprintf(line0, sizeof(line0), "AYAM MENETAS!!!");
    snprintf(line0, sizeof(line0), "T:%.1fC H:%.0f%%", currentTemp, currentHumidity);
    snprintf(line1, sizeof(line1), "CHICK HATCHED!!!");
  } else if (doorOpen) {
    snprintf(line0, sizeof(line0), "!PINTU TERBUKA! ");
    snprintf(line1, sizeof(line1), "LDR:%d BAHAYA!", currentLdr);
  } else if (sensorError) {
    snprintf(line0, sizeof(line0), "ERR SENSOR DHT22");
    snprintf(line1, sizeof(line1), "S:ERROR   M:%-4s", currentMode.substring(0, 4).c_str());
  } else {
    // Baris 0: T:37.8C H:55%
    snprintf(line0, sizeof(line0), "T:%.1fC  H:%.0f%% ", currentTemp, currentHumidity);
    // Baris 1: S:OPTIMAL M:AUTO
    const char* stCode = systemState.c_str();
    snprintf(line1, sizeof(line1), "S:%-8s M:%-4s", stCode, currentMode.substring(0, 4).c_str());
  }

  lcd.setCursor(0, 0);
  lcd.print(line0);
  lcd.setCursor(0, 1);
  lcd.print(line1);
}

// ================= MQTT CONNECTION HANDLER =================
void handleMqttConnection() {
  if (WiFi.status() != WL_CONNECTED) {
    return;
  }

  if (!mqttClient.connected()) {
    unsigned long now = millis();
    if (now - lastMqttRetryTime >= MQTT_RETRY_INTERVAL) {
      lastMqttRetryTime = now;
      Serial.print(F("Connecting to MQTT broker... "));

      String clientId = String(DEVICE_ID) + "-" + String(random(0xffff), HEX);
      // LWT: OFFLINE payload, retain true, QoS 1
      if (mqttClient.connect(clientId.c_str(), TOPIC_STATUS, 1, true, "OFFLINE")) {
        Serial.println(F("CONNECTED!"));
        // Publish ONLINE status with retain true
        mqttClient.publish(TOPIC_STATUS, "ONLINE", true);
        // Subscribe to command topic with QoS 1
        mqttClient.subscribe(TOPIC_COMMAND, 1);
        Serial.printf("Subscribed to command topic: %s\n", TOPIC_COMMAND);
      } else {
        Serial.print(F("FAILED, rc="));
        Serial.println(mqttClient.state());
      }
    }
  } else {
    mqttClient.loop();
  }
}

// ================= MQTT COMMAND CALLBACK =================
void mqttCallback(char* topic, byte* payload, unsigned int length) {
  StaticJsonDocument<256> doc;
  DeserializationError err = deserializeJson(doc, payload, length);
  if (err) {
    Serial.print(F("[MQTT] JSON parse error: "));
    Serial.println(err.c_str());
    return;
  }

  const char* cmd = doc["cmd"];
  if (!cmd) return;

  Serial.printf("[MQTT RX] Command received: %s\n", cmd);

  if (strcmp(cmd, "TURN_SERVO") == 0) {
    advanceServo();
    lastServoTurnTime = millis();
    publishTelemetry();
    Serial.printf("[CMD EXEC] Servo rotated to %s (%d deg)\n", servoPosition.c_str(), servoAngle);

  } else if (strcmp(cmd, "MUTE_ALARM") == 0) {
    alarmMuted = true;
    noTone(PIN_BUZZER);
    buzzerAlarmState = false;
    publishTelemetry();
    Serial.println(F("[CMD EXEC] Alarm buzzer MUTED"));

  } else if (strcmp(cmd, "SET_MODE") == 0) {
    const char* val = doc["value"];
    if (val) {
      if (strcmp(val, "AUTO") == 0 || strcmp(val, "MANUAL") == 0) {
        currentMode = String(val);
        publishTelemetry();
        Serial.printf("[CMD EXEC] Mode changed to %s\n", currentMode.c_str());
      }
    }

  } else if (strcmp(cmd, "RESET_HATCH") == 0) {
    chickHatched = false;
    publishTelemetry();
    Serial.println(F("[CMD EXEC] Chick hatched status RESET to false"));
  }
}
