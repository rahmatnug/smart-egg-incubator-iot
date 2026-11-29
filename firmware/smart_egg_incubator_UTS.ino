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
#define USE_WOKWI false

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

// --- Parameter Keamanan & Filter Sensor ---
const unsigned long DURASI_MUTE          = 30000UL; // Durasi mute alarm: 30 detik
const unsigned long PIR_BLANKING_SERVO   = 5000UL;  // Abaikan PIR 5 detik setelah servo bergerak
const unsigned long PIR_CONFIRM_DURATION = 4000UL;  // PIR harus HIGH terus-menerus 4 detik agar valid
const unsigned long LDR_LAMP_COOLDOWN    = 1000UL;  // Jeda 1 detik setelah bohlam mati sebelum cek LDR

// --- Objek Hardware & Klien ---
LiquidCrystal_I2C* lcd = nullptr;
uint8_t alamatLCD = 0;
bool lcdAktif = false;

DHT dht(DHTPIN, DHTTYPE);
Servo myservo;
WiFiClient espClient;
PubSubClient mqttClient(espClient);

// --- Status Aktuator & Diagnostik Sistem ---
bool lampuNyala          = false;
bool lampuSebelumnya     = false;
bool kipasNyala          = false;
bool doorOpen            = false;
bool hatchMonitorEnabled = false; // Default OFF (hari 1-17); aktifkan ON saat hari 18-21 atau uji coba
bool chickHatched        = false; // Latched status deteksi penetasan anak ayam
bool buzzerAlarm         = false;
bool alarmMuted          = false;
String currentMode       = "AUTO";

// Posisi Servo 3-Arah: Tengah (90°) -> Kiri (45°) -> Tengah (90°) -> Kanan (135°)
int currentServoAngle  = 90;
String currentServoPos = "TENGAH";
int servoSequenceIndex = 0;

// Penyimpanan pembacaan DHT22 (toleran error sesekali)
float suhuTerakhir   = NAN;
float lembapTerakhir = NAN;
int gagalBerturut    = 0;
const int BATAS_GAGAL = 3;
bool dhtValid        = false;
int rawLDR           = 1;
bool adaGerakan      = false;

// --- Timing Non-Blocking (millis) ---
unsigned long waktuSimpanDHT     = 0;
const unsigned long intervalDHT  = 2500; // Baca DHT22 tiap 2.5 detik

unsigned long waktuSimpanPIR     = 0;
const unsigned long intervalPIR  = 250;  // Sampling cepat PIR/LDR tiap 250 ms

unsigned long waktuSimpanMQTT    = 0;
const unsigned long intervalMQTT = 2000; // Publish telemetri tiap 2 detik

unsigned long waktuSimpanLCD     = 0;
const unsigned long intervalLCD  = 1000; // Update LCD tiap 1 detik

unsigned long waktuSimpanServo   = 0;
unsigned long waktuServoTerakhir = 0;
unsigned long waktuMuteMulai     = 0;
unsigned long waktuLampuMati     = 0;
unsigned long pirHighStartTime   = 0;
unsigned long waktuReconnectMQTT = 0;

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
  if (lampuSebelumnya && !nyala) {
    waktuLampuMati = millis(); // Catat waktu bohlam padam untuk cooldown LDR
  }
  lampuSebelumnya = nyala;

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
  waktuServoTerakhir = millis(); // Aktifkan jendela buta PIR 5 detik agar tidak salah deteksi
  pirHighStartTime   = 0;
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
    Serial.println("👉 Perintah Dashboard: Mute alarm selama 30 detik.");
    alarmMuted     = true;
    waktuMuteMulai = millis();
    digitalWrite(BUZZER_PIN, LOW);
    buzzerAlarm    = false;
  }
  else if (strcmp(cmd, "SET_MODE") == 0) {
    const char* val = doc["value"];
    if (val && (strcmp(val, "AUTO") == 0 || strcmp(val, "MANUAL") == 0)) {
      currentMode = String(val);
      Serial.printf("👉 Perintah Dashboard: Ubah mode ke %s\n", currentMode.c_str());
    }
  }
  else if (strcmp(cmd, "SET_HEATER") == 0) {
    if (currentMode == "MANUAL") {
      lampuNyala = doc["value"] | false;
      setLampu(lampuNyala);
      Serial.printf("👉 Kontrol Manual Lampu Pemanas: %s\n", lampuNyala ? "ON" : "OFF");
    } else {
      Serial.println("⚠️ Abaikan SET_HEATER: Sistem masih dalam mode AUTO.");
    }
  }
  else if (strcmp(cmd, "SET_FAN") == 0) {
    if (currentMode == "MANUAL") {
      kipasNyala = doc["value"] | false;
      setKipas(kipasNyala);
      Serial.printf("👉 Kontrol Manual Kipas Pendingin: %s\n", kipasNyala ? "ON" : "OFF");
    } else {
      Serial.println("⚠️ Abaikan SET_FAN: Sistem masih dalam mode AUTO.");
    }
  }
  else if (strcmp(cmd, "SET_HATCH_MONITOR") == 0) {
    hatchMonitorEnabled = doc["value"] | false;
    pirHighStartTime    = 0;
    if (!hatchMonitorEnabled) {
      chickHatched = false;
    }
    Serial.printf("👉 Monitoring Penetasan PIR: %s\n", hatchMonitorEnabled ? "AKTIF" : "NONAKTIF");
  }
  else if (strcmp(cmd, "RESET_HATCH") == 0) {
    Serial.println("👉 Perintah Dashboard: Reset status penetasan anak ayam.");
    chickHatched     = false;
    pirHighStartTime = 0;
  }
}

void reconnectMQTT() {
  if (WiFi.status() != WL_CONNECTED) return;
  if (mqttClient.connected()) return;

  Serial.print("🔌 Menghubungkan ke EMQX MQTT...");
  String clientId = "ESP32-Incubator-" + String(random(0xffff), HEX);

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

  unsigned long sekarang = millis();
  int sisaMuteDetik = 0;
  if (alarmMuted && (sekarang - waktuMuteMulai < DURASI_MUTE)) {
    sisaMuteDetik = (int)((DURASI_MUTE - (sekarang - waktuMuteMulai)) / 1000UL);
  }

  StaticJsonDocument<640> doc;
  doc["device_id"] = device_id;
  doc["mode"]      = currentMode;

  JsonObject sensors = doc.createNestedObject("sensors");
  if (dhtValid) {
    sensors["temperature"] = serialized(String(suhuTerakhir, 1));
    sensors["humidity"]    = serialized(String(lembapTerakhir, 1));
  } else {
    sensors["temperature"] = 0.0;
    sensors["humidity"]    = 0.0;
  }
  sensors["ldr_raw"]    = rawLDR;
  sensors["pir_motion"] = adaGerakan;

  JsonObject actuators = doc.createNestedObject("actuators");
  actuators["heater_relay"]   = lampuNyala;
  actuators["cooling_fan"]    = kipasNyala;
  actuators["servo_angle"]    = currentServoAngle;
  actuators["servo_position"] = currentServoPos;
  actuators["buzzer_alarm"]   = buzzerAlarm;
  actuators["alarm_muted"]    = alarmMuted;
  actuators["mute_remaining"] = sisaMuteDetik;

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
  diagnostics["system_state"]          = systemState;
  diagnostics["door_open"]             = doorOpen;
  diagnostics["hatch_monitor_enabled"] = hatchMonitorEnabled;
  diagnostics["chick_hatched"]         = chickHatched;
  diagnostics["sensor_error"]          = !dhtValid;

  char jsonBuffer[640];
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
  Serial.println("🥚 SMART EGG INCUBATOR ESP32 v2.1 - UTS 🥚");
  Serial.printf ("Mode: %s\n", USE_WOKWI ? "Wokwi Simulation" : "Hardware Fisik");
  Serial.println("==========================================");

  Wire.begin(21, 22);
  dht.begin();

  pinMode(BUZZER_PIN, OUTPUT);
  pinMode(pinLDR, INPUT);
  pinMode(PIN_PIR, INPUT);

  digitalWrite(BUZZER_PIN, LOW);
  setLampu(false);
  setKipas(false);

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
    Serial.println("❌ Tidak ada perangkat I2C terdeteksi di GPIO 21 / 22!");
  }

  myservo.setPeriodHertz(50);
  myservo.attach(servoPin, 500, 2400);
  myservo.write(currentServoAngle);
  waktuServoTerakhir = millis();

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

  mqttClient.setServer(mqtt_broker, mqtt_port);
  mqttClient.setCallback(mqttCallback);
  mqttClient.setBufferSize(640);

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

  // 2. Timer Pengembalian Mute Alarm Otomatis Setelah 30 Detik
  if (alarmMuted && (waktuSekarang - waktuMuteMulai >= DURASI_MUTE)) {
    alarmMuted = false;
    Serial.println("🔔 Durasi mute 30 detik selesai, alarm kembali aktif jika bahaya masih ada.");
  }

  // 3. Sampling Cepat Sensor Keamanan Pintu (LDR) & Penetasan (PIR) tiap 250 ms
  if (waktuSekarang - waktuSimpanPIR >= intervalPIR) {
    waktuSimpanPIR = waktuSekarang;

    // A. Evaluasi Pintu via LDR (Hanya saat lampu bohlam dalam keadaan mati + jeda 1 detik)
    rawLDR = digitalRead(pinLDR);
    bool adaCahaya = LDR_CAHAYA_TERANG_LOW ? (rawLDR == LOW) : (rawLDR == HIGH);

    if (lampuNyala || (waktuSekarang - waktuLampuMati < LDR_LAMP_COOLDOWN)) {
      // Bohlam di dalam boks kardus sedang menyala/redup -> abaikan agar tidak salah deteksi
      doorOpen = false;
    } else {
      // Bohlam mati: bagian dalam kardus harus gelap; jika terang berarti pintu terbuka
      doorOpen = adaCahaya;
    }

    // B. Evaluasi Sensor Gerak PIR dengan Filter Servo & Durasi Berkelanjutan
    adaGerakan = (digitalRead(PIN_PIR) == HIGH);
    bool servoSedangBergerak = (waktuSekarang - waktuServoTerakhir < PIR_BLANKING_SERVO);

    if (hatchMonitorEnabled && !servoSedangBergerak) {
      if (adaGerakan) {
        if (pirHighStartTime == 0) {
          pirHighStartTime = waktuSekarang;
        } else if (waktuSekarang - pirHighStartTime >= PIR_CONFIRM_DURATION) {
          chickHatched = true; // Gerakan nyata terkonfirmasi minimal 4 detik
        }
      } else {
        pirHighStartTime = 0; // Reset jika hanya gangguan sesaat (< 4 detik)
      }
    } else {
      pirHighStartTime = 0;
    }
  }

  // 4. Pembacaan Sensor DHT22 & Kontrol Iklim Berkala (Tiap 2500 ms)
  if (waktuSekarang - waktuSimpanDHT >= intervalDHT) {
    waktuSimpanDHT = waktuSekarang;

    float suhuBaru   = dht.readTemperature();
    float lembapBaru = dht.readHumidity();

    if (isnan(suhuBaru) || isnan(lembapBaru)) {
      gagalBerturut++;
    } else {
      gagalBerturut  = 0;
      suhuTerakhir   = suhuBaru;
      lembapTerakhir = lembapBaru;
    }

    dhtValid = (gagalBerturut < BATAS_GAGAL) && !isnan(suhuTerakhir);
    float suhu = suhuTerakhir;

    bool bahayaSuhu = false;
    if (dhtValid) {
      bahayaSuhu = (suhu > SUHU_MAX || suhu < SUHU_MIN);
    } else {
      bahayaSuhu = true;
    }

    // Kontrol otomatis lampu & kipas hanya berjalan pada mode AUTO
    if (currentMode == "AUTO") {
      if (dhtValid) {
        if (suhu < SUHU_MIN) {
          lampuNyala = true;
        } else if (suhu >= SUHU_LAMPU_MATI) {
          lampuNyala = false;
        }

        if (suhu > SUHU_MAX) {
          kipasNyala = true;
        } else if (suhu <= (SUHU_MAX - HISTERESIS_KIPAS)) {
          kipasNyala = false;
        }
      } else {
        lampuNyala = false;
        kipasNyala = true;
      }

      setLampu(lampuNyala);
      setKipas(kipasNyala);
    }

    // Logika Buzzer Alarm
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
      digitalWrite(BUZZER_PIN, LOW);
      buzzerAlarm = false;
      alarmMuted  = false;
    }

    // Log Serial Monitor
    if (dhtValid) {
      Serial.printf("[%s] Suhu: %.1f C | Lembap: %.1f%% | ", currentMode.c_str(), suhu, lembapTerakhir);
    } else {
      Serial.printf("[%s] DHT22: Error (%d) | ", currentMode.c_str(), gagalBerturut);
    }
    Serial.printf("LDR:%d (%s) | ", rawLDR, doorOpen ? "PINTU TERBUKA!" : "Aman");
    Serial.printf("PIR:%d [Mon:%s] | ", adaGerakan ? 1 : 0, hatchMonitorEnabled ? (chickHatched ? "MENETAS!" : "ON") : "OFF");
    Serial.printf("Lampu:%s | Kipas:%s\n", lampuNyala ? "ON" : "OFF", kipasNyala ? "ON" : "OFF");
  }

  // 5. Pemutaran Rak Telur Periodik (Hanya Mode AUTO)
  if (currentMode == "AUTO") {
    if (waktuSekarang - waktuSimpanServo >= intervalPutarTelur) {
      waktuSimpanServo = waktuSekarang;
      putarRakBerikutnya();
    }
  }

  // 6. Update Tampilan LCD 16x2 I2C (Tiap 1000 ms)
  if (lcdAktif && (waktuSekarang - waktuSimpanLCD >= intervalLCD)) {
    waktuSimpanLCD = waktuSekarang;

    char baris0[17];
    if (doorOpen) {
      snprintf(baris0, sizeof(baris0), "PINTU TERBUKA!");
    } else if (chickHatched) {
      snprintf(baris0, sizeof(baris0), "TELUR MENETAS!  ");
    } else if (dhtValid) {
      snprintf(baris0, sizeof(baris0), "S:%.1fC H:%d%%", suhuTerakhir, (int)lembapTerakhir);
    } else {
      snprintf(baris0, sizeof(baris0), "S:--.-C H:--%%");
    }
    lcdCetakBaris(0, baris0);

    char baris1[17];
    snprintf(baris1, sizeof(baris1), "%c L:%-3s K:%-3s %s",
             currentMode == "AUTO" ? 'A' : 'M',
             lampuNyala ? "ON" : "OFF",
             kipasNyala ? "ON" : "OFF",
             currentServoPos.c_str());
    lcdCetakBaris(1, baris1);
  }

  // 7. Publish Telemetri MQTT (Tiap 2000 ms)
  if (waktuSekarang - waktuSimpanMQTT >= intervalMQTT) {
    waktuSimpanMQTT = waktuSekarang;
    publishTelemetry();
  }
}