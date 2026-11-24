/*
 * SMART EGG INCUBATOR - ESP32 FIRMWARE
 * Project: smart-egg-incubator
 * Hardware: ESP32 DevKit v4, DHT22, LDR Photoresistor, Relay 1, Kipas Pendingin DC,
 *           Servo SG90, Buzzer Alarm, LED Alarm Merah, LCD 16x2 I2C (0x27).
 * Protocol: MQTT via EMQX (broker.emqx.io:1883) with LWT support.
 * Architecture: Non-blocking millis() without delay() in loop().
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
#define PIN_LDR          34  // Analog input AO (ESP32 ADC1_CH6)
#define PIN_RELAY        26  // Relay Pemanas Lampu
#define PIN_FAN          14  // Kipas Pendingin DC (LED Biru)
#define PIN_SERVO        13  // Servo Pemutar Rak Telur
#define PIN_BUZZER       19  // Buzzer Alarm (1000 Hz)
#define PIN_ALARM_LED    25  // LED Alarm Merah
#define PIN_I2C_SDA      21  // LCD I2C SDA
#define PIN_I2C_SCL      22  // LCD I2C SCL

// ================= CONFIGURATION & CONSTANTS =================
#define DHTTYPE          DHT22
#define LDR_DARK_THRESH  500       // Nilai ADC di bawah 500 = gelap/rusak
#define TEMP_MIN_IDEAL   37.5f     // Batas bawah suhu ideal (°C)
#define TEMP_MAX_IDEAL   38.5f     // Batas atas suhu ideal (°C)
#define TEMP_CRIT_LOW    35.0f     // Batas kritis suhu terlalu dingin (°C)
#define TEMP_CRIT_HIGH   40.0f     // Batas kritis suhu terlalu panas (°C)
#define HUM_MIN_IDEAL    50.0f     // Kelembapan minimal ideal (%)
#define HUM_MAX_IDEAL    60.0f     // Kelembapan maksimal ideal (%)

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
int currentLdr = 2500;

bool heaterRelayState = false;
bool coolingFanState = false;
int servoAngle = 0;
bool buzzerAlarmState = false;

bool systemAlarmActive = false;
bool alarmMuted = false;
bool lampFailure = false;
bool sensorError = false;
String systemState = "OPTIMAL";

// ================= NON-BLOCKING TIMERS =================
unsigned long lastSensorReadTime = 0;
const unsigned long SENSOR_INTERVAL = 2000;    // Baca sensor tiap 2 detik

unsigned long lastTelemetryTime = 0;
const unsigned long TELEMETRY_INTERVAL = 2000; // Kirim MQTT tiap 2 detik

unsigned long lastServoTurnTime = 0;
const unsigned long SERVO_INTERVAL = 10000;    // Putar servo tiap 10 detik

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

// ================= SETUP =================
void setup() {
  Serial.begin(115200);
  Serial.println(F("\n========================================"));
  Serial.println(F("    SMART EGG INCUBATOR - ESP32 BOOT    "));
  Serial.println(F("========================================"));

  // Inisialisasi GPIO
  pinMode(PIN_RELAY, OUTPUT);
  pinMode(PIN_FAN, OUTPUT);
  pinMode(PIN_BUZZER, OUTPUT);
  pinMode(PIN_ALARM_LED, OUTPUT);
  pinMode(PIN_LDR, INPUT);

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
  lcd.print("Booting system..");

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

  // 3. Putar Servo Periodik Otomatis (tiap 10 detik di mode AUTO)
  if (currentMode == "AUTO") {
    if (currentMillis - lastServoTurnTime >= SERVO_INTERVAL) {
      lastServoTurnTime = currentMillis;
      servoAngle = (servoAngle == 0) ? 45 : 0;
      trayServo.write(servoAngle);
      Serial.printf("[SERVO AUTO] Rak berputar ke sudut: %d deg\n", servoAngle);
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

// ================= READING SENSORS =================
void readSensors() {
  float t = dht.readTemperature();
  float h = dht.readHumidity();
  int ldr = analogRead(PIN_LDR);

  if (isnan(t) || isnan(h)) {
    sensorError = true;
    Serial.println(F("[ERROR] Gagal membaca sensor DHT22!"));
  } else {
    sensorError = false;
    currentTemp = t;
    currentHumidity = h;
  }
  currentLdr = ldr;
}

// ================= CONTROL LOGIC =================
void controlSystem() {
  // Evaluasi Lamp Failure: jika heater ON tapi LDR gelap (< 500)
  if (heaterRelayState && currentLdr < LDR_DARK_THRESH) {
    lampFailure = true;
  } else {
    lampFailure = false;
  }

  // Evaluasi Status Sistem & Alarm Kritis
  bool tempCritical = (!sensorError && (currentTemp <= TEMP_CRIT_LOW || currentTemp >= TEMP_CRIT_HIGH));

  if (sensorError || lampFailure || tempCritical) {
    systemState = "CRITICAL";
    systemAlarmActive = true;
  } else {
    systemAlarmActive = false;
    alarmMuted = false; // Reset status mute saat kondisi kembali aman

    if (currentTemp < TEMP_MIN_IDEAL) {
      systemState = "HEATING";
    } else if (currentTemp > TEMP_MAX_IDEAL) {
      systemState = "COOLING";
    } else {
      systemState = "OPTIMAL";
    }
  }

  // Kontrol Aktuator Otomatis (hanya berlaku pada mode AUTO)
  if (currentMode == "AUTO") {
    if (sensorError) {
      heaterRelayState = false;
      coolingFanState = false;
    } else if (currentTemp < TEMP_MIN_IDEAL) {
      heaterRelayState = true;
      coolingFanState = false;
    } else if (currentTemp > TEMP_MAX_IDEAL) {
      heaterRelayState = false;
      coolingFanState = true;
    } else {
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
  StaticJsonDocument<384> doc;

  doc["device_id"] = DEVICE_ID;
  doc["mode"] = currentMode;

  JsonObject sensors = doc.createNestedObject("sensors");
  sensors["temperature"] = serialized(String(currentTemp, 1));
  sensors["humidity"] = serialized(String(currentHumidity, 1));
  sensors["ldr_raw"] = currentLdr;

  JsonObject actuators = doc.createNestedObject("actuators");
  actuators["heater_relay"] = heaterRelayState;
  actuators["cooling_fan"] = coolingFanState;
  actuators["servo_angle"] = servoAngle;
  actuators["buzzer_alarm"] = buzzerAlarmState;

  JsonObject diagnostics = doc.createNestedObject("diagnostics");
  diagnostics["system_state"] = systemState;
  diagnostics["lamp_failure"] = lampFailure;
  diagnostics["sensor_error"] = sensorError;

  char buffer[384];
  size_t n = serializeJson(doc, buffer);
  mqttClient.publish(TOPIC_TELEMETRY, buffer, n);
}

// ================= UPDATE LCD =================
void updateLcd() {
  // Baris 0: T:37.8C  H:55.4%
  char line0[17];
  if (sensorError) {
    snprintf(line0, sizeof(line0), "ERR SENSOR DHT22");
  } else {
    snprintf(line0, sizeof(line0), "T:%.1fC  H:%.0f%% ", currentTemp, currentHumidity);
  }

  // Baris 1: S:OPTIMAL  M:AUTO
  char line1[17];
  const char* stCode = systemState.c_str();
  if (lampFailure) stCode = "LAMP-FAIL";
  snprintf(line1, sizeof(line1), "S:%-8s M:%-4s", stCode, currentMode.substring(0, 4).c_str());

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
    servoAngle = (servoAngle == 0) ? 45 : 0;
    trayServo.write(servoAngle);
    lastServoTurnTime = millis();
    publishTelemetry();
    Serial.printf("[CMD EXEC] Servo rotated to %d deg\n", servoAngle);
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
  }
}
