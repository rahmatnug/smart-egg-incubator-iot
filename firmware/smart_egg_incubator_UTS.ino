#include "DHT.h"
#include <WiFi.h>
#include <ESP32Servo.h>        // Library Servo untuk ESP32
#include <Wire.h>
#include <LiquidCrystal_I2C.h> // Library LCD 16x2 I2C
#include <PubSubClient.h>      // Library MQTT PubSubClient
#include <ArduinoJson.h>       // Library JSON

// ==========================================
// SAKELAR KONFIGURASI SIMULASI / HARDWARE FISIK
// ==========================================
// Set 'true' untuk simulasi Wokwi (WiFi "Wokwi-GUEST", interval putar rak 10 detik)
// Set 'false' untuk alat fisik (WiFi "vivo", interval putar rak 3 jam)
#define USE_WOKWI true

#if USE_WOKWI
  const char* ssid     = "Wokwi-GUEST";
  const char* password = "";
  const unsigned long intervalPutarTelur = 10000UL; // 10 detik (demo simulasi)
#else
  const char* ssid     = "vivo";
  const char* password = "DDDDDDDD";
  const unsigned long intervalPutarTelur = 3UL * 60UL * 60UL * 1000UL; // 3 jam (alat fisik)
#endif

// --- Konfigurasi MQTT Broker ---
const char* mqtt_broker       = "broker.emqx.io";
const int   mqtt_port         = 1883;
const char* topic_status      = "incubator/esp32-01/status";
const char* topic_telemetry   = "incubator/esp32-01/telemetry";
const char* topic_command     = "incubator/esp32-01/command";
const char* device_id         = "incubator-esp32-01";

// --- Definisi Pin Komponen (Sesuai Hardware Asli UTS) ---
#define DHTPIN 4          // DHT22 di GPIO 4
#define DHTTYPE DHT22     // Tipe sensor DHT22
#define BUZZER_PIN 17     // Buzzer di GPIO 17
#define RELAY_PEMANAS 18  // Relay Lampu/Pemanas di GPIO 18 (active-LOW)
#define PIN_KIPAS 27      // Relay Kipas di GPIO 27 (active-LOW)
const int pinLDR = 34;    // Sensor Cahaya (LDR, pin DO digital) di GPIO 34
const int servoPin = 13;  // Motor Servo MG90S di GPIO 13
#define PIN_PIR 14        // Sensor Gerak PIR HC-SR501 di GPIO 14

// --- Batas Suhu (°C) ---
const float SUHU_MIN         = 37.0;  // Di bawah 37.0°C lampu pemanas menyala
const float SUHU_LAMPU_MATI  = 37.5;  // Lampu pemanas mati saat suhu >= 37.5°C
const float SUHU_MAX         = 38.5;  // Di atas 38.5°C kipas pendingin menyala
const float HISTERESIS_KIPAS = 0.5;   // Kipas mati lagi di SUHU_MAX - 0.5 (38.0°C)

// --- Pengaturan Sensor Cahaya LDR ---
// pin DO menghasilkan LOW saat mendeteksi cahaya terang (pintu terbuka)
const bool LDR_CAHAYA_TERANG_LOW = true;

// --- Objek Hardware & Klien ---
LiquidCrystal_I2C* lcd = nullptr;
uint8_t alamatLCD = 0;
bool lcdAktif = false;

DHT dht(DHTPIN, DHTTYPE);
Servo myservo;
WiFiClient espClient;
PubSubClient mqttClient(espClient);

// --- Status Aktuator & Diagnostik Sistem ---
bool lampuNyala    = false;
bool kipasNyala    = false;
bool doorOpen      = false;
bool chickHatched  = false; // Latched status deteksi penetasan anak ayam
bool buzzerAlarm   = false;
bool alarmMuted    = false;
String currentMode = "AUTO";

// Posisi Servo 3-Arah: Tengah (90°) -> Kiri (45°) -> Tengah (90°) -> Kanan (135°)
int currentServoAngle  = 90;
String currentServoPos = "TENGAH";
int servoSequenceIndex = 0;

// Penyimpanan pembacaan DHT22 (toleran error sesekali)
float suhuTerakhir = NAN;
float lembapTerakhir = NAN;
int gagalBerturut = 0;
const int BATAS_GAGAL = 3;
bool dhtValid = false;
int rawLDR = 1;
bool adaGerakan = false;

// --- Timing Non-Blocking (millis) ---
unsigned long waktuSimpanDHT       = 0;
const unsigned long intervalDHT    = 2500; // Baca sensor tiap 2.5 detik

unsigned long waktuSimpanMQTT      = 0;
const unsigned long intervalMQTT   = 2000; // Publish telemetri tiap 2 detik

unsigned long waktuSimpanLCD       = 0;
const unsigned long intervalLCD    = 1000; // Update LCD tiap 1 detik

unsigned long waktuSimpanServo     = 0;
unsigned long waktuReconnectMQTT   = 0;

// ==========================================
// FUNGSI HARDWARE & PERIPHERAL
// ==========================================

uint8_t cariAlamatI2C() {
  for (uint8_t addr = 1; addr < 127; addr++) {
    Wire.beginTransmission(addr);
    if (Wire.endTransmission() == 0) {
      return addr;
    }
  }
  return 0;
}

void lcdCetakBaris(uint8_t baris, const char* teks) {
  if (!lcdAktif || lcd == nullptr) return;
  char buffer[17];
  snprintf(buffer, sizeof(buffer), "%-16s", teks);
  lcd->setCursor(0, baris);
  lcd->print(buffer);
}

// Relay active-LOW:
// ON  -> pin OUTPUT dan ditarik LOW
// OFF -> pin dilepas (INPUT) agar modul menarik IN ke 5V sendiri
void setLampu(bool nyala) {
  if (nyala) {
    pinMode(RELAY_PEMANAS, OUTPUT);
    digitalWrite(RELAY_PEMANAS, LOW);
  } else {
    pinMode(RELAY_PEMANAS, INPUT);
  }
}

void setKipas(bool nyala) {
  if (nyala) {
    pinMode(PIN_KIPAS, OUTPUT);
    digitalWrite(PIN_KIPAS, LOW);
  } else {
    pinMode(PIN_KIPAS, INPUT);
  }
}

// Pergerakan rak telur 3-posisi (non-blocking)
void putarRakBerikutnya() {
  servoSequenceIndex = (servoSequenceIndex + 1) % 4;
  switch (servoSequenceIndex) {
    case 0:
      currentServoAngle = 90;
      currentServoPos = "TENGAH";
      break;
    case 1:
      currentServoAngle = 45;
      currentServoPos = "KIRI";
      break;
    case 2:
      currentServoAngle = 90;
      currentServoPos = "TENGAH";
      break;
    case 3:
      currentServoAngle = 135;
      currentServoPos = "KANAN";
      break;
  }
  myservo.write(currentServoAngle);
  Serial.printf("🔄 Servo berpindah ke posisi: %s (%d°)\n", currentServoPos.c_str(), currentServoAngle);
}

// ==========================================
// MQTT CALLBACK & HANDLER PERINTAH
// ==========================================

void mqttCallback(char* topic, byte* payload, unsigned int length) {
  char message[256];
  if (length >= sizeof(message)) length = sizeof(message) - 1;
  memcpy(message, payload, length);
  message[length] = '\0';

  Serial.printf("📥 MQTT RX [%s]: %s\n", topic, message);

  StaticJsonDocument<256> doc;
  DeserializationError error = deserializeJson(doc, message);
  if (error) {
    Serial.print("❌ JSON parse failed: ");
    Serial.println(error.c_str());
    return;
  }

  const char* cmd = doc["cmd"];
  if (!cmd) return;

  if (strcmp(cmd, "TURN_SERVO") == 0) {
    Serial.println("👉 Perintah Dashboard: Putar rak telur manual sekarang!");
    putarRakBerikutnya();
  }
  else if (strcmp(cmd, "MUTE_ALARM") == 0) {
    Serial.println("👉 Perintah Dashboard: Mute alarm sementara.");
    alarmMuted = true;
    digitalWrite(BUZZER_PIN, LOW);
    buzzerAlarm = false;
  }
  else if (strcmp(cmd, "SET_MODE") == 0) {
    const char* val = doc["value"];
    if (val && (strcmp(val, "AUTO") == 0 || strcmp(val, "MANUAL") == 0)) {
      currentMode = String(val);
      Serial.printf("👉 Perintah Dashboard: Ubah mode ke %s\n", currentMode.c_str());
    }
  }
  else if (strcmp(cmd, "RESET_HATCH") == 0) {
    Serial.println("👉 Perintah Dashboard: Reset status penetasan anak ayam.");
    chickHatched = false;
  }
}

void reconnectMQTT() {
  if (WiFi.status() != WL_CONNECTED) return;
  if (mqttClient.connected()) return;

  Serial.print("🔌 Menghubungkan ke EMQX MQTT...");
  String clientId = "ESP32-Incubator-" + String(random(0xffff), HEX);

  // Connect dengan Last Will and Testament (LWT) retain = true
  if (mqttClient.connect(clientId.c_str(), topic_status, 1, true, "OFFLINE")) {
    Serial.println(" Berhasil terhubung!");
    mqttClient.publish(topic_status, "ONLINE", true);
    mqttClient.subscribe(topic_command, 1);
    Serial.printf("📡 Terdaftar pada topik perintah: %s\n", topic_command);
  } else {
    Serial.printf(" Gagal, rc=%d. Mencoba lagi dalam 5 detik...\n", mqttClient.state());
  }
}

void publishTelemetry() {
  if (!mqttClient.connected()) return;

  StaticJsonDocument<512> doc;
  doc["device_id"] = device_id;
  doc["mode"]      = currentMode;

  JsonObject sensors = doc.createNestedObject("sensors");
  sensors["temperature"] = dhtValid ? serialized(String(suhuTerakhir, 1)) : 0.0;
  sensors["humidity"]    = dhtValid ? serialized(String(lembapTerakhir, 1)) : 0.0;
  sensors["ldr_raw"]     = rawLDR;
  sensors["pir_motion"]  = adaGerakan;

  JsonObject actuators = doc.createNestedObject("actuators");
  actuators["heater_relay"]   = lampuNyala;
  actuators["cooling_fan"]    = kipasNyala;
  actuators["servo_angle"]    = currentServoAngle;
  actuators["servo_position"] = currentServoPos;
  actuators["buzzer_alarm"]   = buzzerAlarm;

  // Penentuan System State untuk diagnostik
  String systemState = "OPTIMAL";
  if (!dhtValid) {
    systemState = "SENSOR_ERROR";
  } else if (doorOpen) {
    systemState = "DOOR_OPEN";
  } else if (suhuTerakhir <= 35.0 || suhuTerakhir >= 40.0) {
    systemState = "CRITICAL";
  } else if (lampuNyala) {
    systemState = "HEATING";
  } else if (kipasNyala) {
    systemState = "COOLING";
  }

  JsonObject diagnostics = doc.createNestedObject("diagnostics");
  diagnostics["system_state"]  = systemState;
  diagnostics["door_open"]     = doorOpen;
  diagnostics["chick_hatched"] = chickHatched;
  diagnostics["sensor_error"]  = !dhtValid;

  char jsonBuffer[512];
  serializeJson(doc, jsonBuffer);
  mqttClient.publish(topic_telemetry, jsonBuffer);
}

// ==========================================
// SETUP
// ==========================================

void setup() {
  Serial.begin(115200);
  delay(300);

  Serial.println("==========================================");
  Serial.println("🥚 SMART EGG INCUBATOR ESP32 v2.0 - UTS 🥚");
  Serial.printf ("Mode: %s\n", USE_WOKWI ? "Wokwi Simulation" : "Hardware Fisik");
  Serial.println("==========================================");

  // I2C ESP32: SDA = GPIO 21, SCL = GPIO 22
  Wire.begin(21, 22);
  dht.begin();

  pinMode(BUZZER_PIN, OUTPUT);
  pinMode(pinLDR, INPUT);
  pinMode(PIN_PIR, INPUT);

  digitalWrite(BUZZER_PIN, LOW);
  setLampu(false);
  setKipas(false);

  // Inisialisasi LCD 16x2 I2C
  alamatLCD = cariAlamatI2C();
  if (alamatLCD != 0) {
    Serial.printf("✅ Perangkat I2C ditemukan di alamat: 0x%02X\n", alamatLCD);
    lcd = new LiquidCrystal_I2C(alamatLCD, 16, 2);
    lcd->init();
    lcd->backlight();
    lcdAktif = true;
    lcdCetakBaris(0, "Inkubator ESP32");
    lcdCetakBaris(1, "LCD Siap!");
  } else {
    Serial.println("❌ Tidak ada perangkat I2C terdeteksi di GPIO 21 (SDA) / 22 (SCL)!");
  }

  // Inisialisasi Servo MG90S
  myservo.setPeriodHertz(50);
  myservo.attach(servoPin, 500, 2400);
  myservo.write(currentServoAngle);

  // Inisialisasi Wi-Fi
  Serial.printf("Menghubungkan ke WiFi: %s\n", ssid);
  WiFi.mode(WIFI_STA);
  WiFi.begin(ssid, password);

  int timeout = 0;
  while (WiFi.status() != WL_CONNECTED && timeout < 20) {
    delay(300);
    Serial.print(".");
    timeout++;
  }
  Serial.println("");

  if (WiFi.status() == WL_CONNECTED) {
    String ipStr = WiFi.localIP().toString();
    Serial.println("✅ WiFi Terhubung! IP: " + ipStr);
    lcdCetakBaris(0, "WiFi Terhubung");
    lcdCetakBaris(1, ipStr.c_str());
  } else {
    Serial.println("⚠️ WiFi Offline (Mode lokal mandiri)");
    lcdCetakBaris(0, "WiFi Offline");
    lcdCetakBaris(1, "Mode Lokal Aktif");
  }

  // Konfigurasi Klien MQTT
  mqttClient.setServer(mqtt_broker, mqtt_port);
  mqttClient.setCallback(mqttCallback);
  mqttClient.setBufferSize(512);

  delay(1000);
}

// ==========================================
// LOOP (ARSITEKTUR NON-BLOCKING MILLIS)
// ==========================================

void loop() {
  unsigned long waktuSekarang = millis();

  // 1. Pemeliharaan Koneksi MQTT
  if (WiFi.status() == WL_CONNECTED) {
    if (!mqttClient.connected()) {
      if (waktuSekarang - waktuReconnectMQTT >= 5000) {
        waktuReconnectMQTT = waktuSekarang;
        reconnectMQTT();
      }
    } else {
      mqttClient.loop();
    }
  }

  // 2. Pembacaan Sensor Berkala (Tiap 2500 ms)
  if (waktuSekarang - waktuSimpanDHT >= intervalDHT) {
    waktuSimpanDHT = waktuSekarang;

    // A. Baca DHT22
    float suhuBaru = dht.readTemperature();
    float lembapBaru = dht.readHumidity();

    if (isnan(suhuBaru) || isnan(lembapBaru)) {
      gagalBerturut++;
    } else {
      gagalBerturut = 0;
      suhuTerakhir = suhuBaru;
      lembapTerakhir = lembapBaru;
    }

    dhtValid = (gagalBerturut < BATAS_GAGAL) && !isnan(suhuTerakhir);
    float suhu = suhuTerakhir;
    float kelembapan = lembapTerakhir;

    // B. Baca LDR (Pin DO Digital)
    rawLDR = digitalRead(pinLDR);
    bool adaCahaya = LDR_CAHAYA_TERANG_LOW ? (rawLDR == LOW) : (rawLDR == HIGH);
    doorOpen = adaCahaya; // Cahaya masuk menandakan pintu inkubator terbuka

    // C. Baca Sensor PIR HC-SR501
    adaGerakan = (digitalRead(PIN_PIR) == HIGH);
    if (adaGerakan) {
      chickHatched = true; // Latched: tetap aktif sampai menerima perintah RESET_HATCH
    }

    // D. Logika Kontrol Lampu & Kipas (Mode AUTO)
    bool bahayaSuhu = false;
    if (currentMode == "AUTO") {
      if (dhtValid) {
        // Lampu Pemanas: ON saat suhu < 37.0°C, OFF saat suhu >= 37.5°C
        if (suhu < SUHU_MIN) {
          lampuNyala = true;
        } else if (suhu >= SUHU_LAMPU_MATI) {
          lampuNyala = false;
        }

        // Kipas Pendingin: ON saat suhu > 38.5°C, OFF saat suhu <= 38.0°C
        if (suhu > SUHU_MAX) {
          kipasNyala = true;
        } else if (suhu <= (SUHU_MAX - HISTERESIS_KIPAS)) {
          kipasNyala = false;
        }

        bahayaSuhu = (suhu > SUHU_MAX || suhu < SUHU_MIN);
      } else {
        // Sensor gagal: demi keselamatan telur, matikan pemanas dan aktifkan sirkulasi udara
        lampuNyala = false;
        kipasNyala = true;
        bahayaSuhu = true;
      }

      setLampu(lampuNyala);
      setKipas(kipasNyala);
    }

    // E. Logika Buzzer Alarm
    bool alarmCondition = doorOpen || bahayaSuhu || (!dhtValid);
    if (alarmCondition) {
      if (!alarmMuted) {
        digitalWrite(BUZZER_PIN, HIGH);
        buzzerAlarm = true;
      } else {
        digitalWrite(BUZZER_PIN, LOW);
        buzzerAlarm = false;
      }
    } else {
      // Kondisi normal: matikan buzzer dan reset status mute
      digitalWrite(BUZZER_PIN, LOW);
      buzzerAlarm = false;
      alarmMuted  = false;
    }

    // F. Log Serial Monitor
    if (dhtValid) {
      Serial.printf("Suhu: %.1f C | Lembap: %.1f%% | ", suhu, kelembapan);
    } else {
      Serial.printf("DHT22: Error (%d) | ", gagalBerturut);
    }
    Serial.printf("LDR:%d (%s) | ", rawLDR, doorOpen ? "PINTU TERBUKA!" : "Aman");
    Serial.printf("PIR:%d (%s) | ", adaGerakan ? 1 : 0, chickHatched ? "MENETAS!" : "Monitoring");
    Serial.printf("Pemanas:%s | Kipas:%s\n",
                  lampuNyala ? "ON" : "OFF",
                  kipasNyala ? "ON" : "OFF");
  }

  // 3. Pemutaran Rak Telur Periodik (Mode AUTO)
  if (currentMode == "AUTO") {
    if (waktuSekarang - waktuSimpanServo >= intervalPutarTelur) {
      waktuSimpanServo = waktuSekarang;
      putarRakBerikutnya();
    }
  }

  // 4. Update Tampilan LCD 16x2 I2C (Tiap 1000 ms)
  if (lcdAktif && (waktuSekarang - waktuSimpanLCD >= intervalLCD)) {
    waktuSimpanLCD = waktuSekarang;

    char baris0[17];
    if (doorOpen) {
      snprintf(baris0, sizeof(baris0), "PINTU TERBUKA!");
    } else if (chickHatched) {
      snprintf(baris0, sizeof(baris0), "ANAK AYAM MENETAS");
    } else if (dhtValid) {
      snprintf(baris0, sizeof(baris0), "S:%.1fC H:%d%%", suhuTerakhir, (int)lembapTerakhir);
    } else {
      snprintf(baris0, sizeof(baris0), "S:--.-C H:--%%");
    }
    lcdCetakBaris(0, baris0);

    char baris1[17];
    snprintf(baris1, sizeof(baris1), "L:%-3s K:%-3s %s",
             lampuNyala ? "ON" : "OFF",
             kipasNyala ? "ON" : "OFF",
             currentServoPos.c_str());
    lcdCetakBaris(1, baris1);
  }

  // 5. Publish Telemetri MQTT (Tiap 2000 ms)
  if (waktuSekarang - waktuSimpanMQTT >= intervalMQTT) {
    waktuSimpanMQTT = waktuSekarang;
    publishTelemetry();
  }
}
