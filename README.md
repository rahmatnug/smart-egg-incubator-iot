# EGG-GUARD IoT - Smart Egg Incubator

[![GitHub Pages](https://img.shields.io/badge/Hosted%20on-GitHub%20Pages-blue?logo=github)](https://rahmatnug.github.io/smart-egg-incubator-iot/)
[![Platform: ESP32](https://img.shields.io/badge/Platform-ESP32%20DevKit%20v4-orange?logo=espressif)](https://www.espressif.com/)
[![Simulator: Wokwi](https://img.shields.io/badge/Simulator-Wokwi-25c2a0?logo=webassembly)](https://wokwi.com)
[![Protocol: MQTT](https://img.shields.io/badge/Protocol-MQTT%20%7C%20EMQX-654FF0)](https://www.emqx.io)

Sistem pemantauan dan kontrol inkubator telur cerdas (*Smart Egg Incubator*) berbasis **ESP32 DevKit v4** dan protokol komunikasi **MQTT (EMQX)**. Sistem ini menggunakan arsitektur *non-blocking* dengan `millis()` untuk menjaga stabilitas pembacaan sensor dan pengendalian aktuator tanpa delay pemblokir, serta dilengkapi Web Dashboard modern bertema *Dark Slate* yang dapat diakses langsung secara real-time via GitHub Pages.

---

## 📋 Daftar Isi
- [Fitur Utama](#-fitur-utama)
- [Spesifikasi Pinout Hardware ESP32](#-spesifikasi-pinout-hardware-esp32)
- [Protokol & Arsitektur MQTT](#-protokol--arsitektur-mqtt)
- [Struktur Direktori](#-struktur-direktori)
- [Panduan Menjalankan Simulasi di Wokwi](#-panduan-menjalankan-simulasi-di-wokwi)
- [Panduan Mengakses Web Dashboard](#-panduan-mengakses-web-dashboard)
- [Lisensi](#-lisensi)

---

## 🚀 Fitur Utama
1. **Regulasi Suhu Presisi & Otomatis**:
   - Rentang Suhu Ideal: **37.5°C – 38.5°C**.
   - Batas Suhu Kritis: **≤ 35.0°C** atau **≥ 40.0°C**.
   - Relay Pemanas Lampu aktif otomatis saat suhu `< 37.5°C`.
   - Kipas Pendingin DC aktif otomatis saat suhu `> 38.5°C`.
2. **Pemutaran Rak Telur Otomatis**:
   - Motor servo memutar rak secara periodik tiap 10 detik (0° ⟷ 45°) pada mode AUTO, serta dapat diputar manual sewaktu-waktu dari dashboard.
3. **Deteksi Kerusakan Lampu (Lamp Failure)**:
   - Menggunakan sensor cahaya LDR (GPIO 34). Jika Relay Heater aktif namun intensitas cahaya LDR `< 500 ADC`, sistem mendiagnosa lampu pemanas putus/rusak dan langsung memicu alarm.
4. **Sistem Alarm Kritis & Mute Jarak Jauh**:
   - Buzzer 1000 Hz dan LED Alarm merah aktif jika terjadi kondisi kritis atau anomali sensor, dengan tombol *Mute Alarm* interaktif pada dashboard.
5. **Koneksi MQTT Non-Blocking & Last Will Testament (LWT)**:
   - Terhubung ke broker publik EMQX dengan status LWT retain `OFFLINE` dan `ONLINE`.
6. **Web Dashboard Real-Time**:
   - Dibangun dengan Vanilla HTML5, CSS3, JavaScript, MQTT.js over Secure WebSocket (`wss://`), dan visualisasi grafik ganda Chart.js dengan garis ambang batas (threshold).

---

## 🔌 Spesifikasi Pinout Hardware ESP32

Mikrokontroler yang digunakan adalah **ESP32 DevKit v4**. Berikut adalah konfigurasi pinout perkabelan resmi:

| Komponen Hardware | Pin ESP32 | Tipe Sinyal | Keterangan & Aturan Kontrol |
| :--- | :--- | :--- | :--- |
| **Sensor Suhu & Kelembapan (DHT22)** | **GPIO 15** | Digital (Bidireksional) | Suhu ideal: 37.5°C – 38.5°C; Kelembapan ideal: 50% – 60% |
| **Sensor Cahaya LDR (Photoresistor AO)** | **GPIO 34** | Analog Input (ADC1_CH6) | Ambang gelap < 500 ADC; Pemicu *Lamp Failure* jika Relay ON |
| **Relay 1 (Pemanas Lampu)** | **GPIO 26** | Digital Output | Aktif (ON) saat suhu < 37.5°C |
| **Kipas Pendingin DC (LED Biru)** | **GPIO 14** | Digital Output | Aktif (ON) saat suhu > 38.5°C |
| **Servo Motor Pemutar Rak Telur** | **GPIO 13** | PWM Output (50 Hz) | Rotasi periodik 0° ⟷ 45° tiap 10 detik (Mode AUTO) |
| **Buzzer Alarm** | **GPIO 19** | Audio / Tone (1000 Hz) | Berbunyi saat kondisi kritis, dapat di-mute dari web |
| **LED Alarm Kritis (Merah)** | **GPIO 25** | Digital Output | Berkedip saat alarm bahaya/kritis aktif |
| **LCD 16x2 I2C (SDA)** | **GPIO 21** | I2C Data | Alamat I2C `0x27`, menampilkan Suhu, RH, dan Status |
| **LCD 16x2 I2C (SCL)** | **GPIO 22** | I2C Clock | Bus I2C bersama (Wire Library) |

---

## 📡 Protokol & Arsitektur MQTT

- **Broker Publik**: `broker.emqx.io`
- **Port TCP (ESP32)**: `1883`
- **Port Secure WebSocket (Dashboard)**: `8084` (`wss://broker.emqx.io:8084/mqtt`)

### Daftar Topik MQTT:

| Topik | Arah | QoS | Retain | Deskripsi & Format Payload |
| :--- | :--- | :---: | :---: | :--- |
| `incubator/esp32-01/status` | ESP32 ➔ Broker/Dash | 1 | `true` | **LWT Status**: Payload `"ONLINE"` saat aktif, `"OFFLINE"` jika terputus tiba-tiba |
| `incubator/esp32-01/telemetry` | ESP32 ➔ Dashboard | 0 | `false` | **Telemetri Berkala** (dikirim tiap 2 detik dalam format JSON) |
| `incubator/esp32-01/command` | Dashboard ➔ ESP32 | 1 | `false` | **Perintah Kontrol** dari Web Dashboard ke ESP32 |

#### Contoh Payload Telemetri (`incubator/esp32-01/telemetry`):
```json
{
  "device_id": "incubator-esp32-01",
  "mode": "AUTO",
  "sensors": {
    "temperature": 37.8,
    "humidity": 55.4,
    "ldr_raw": 2840
  },
  "actuators": {
    "heater_relay": false,
    "cooling_fan": false,
    "servo_angle": 45,
    "buzzer_alarm": false
  },
  "diagnostics": {
    "system_state": "OPTIMAL",
    "lamp_failure": false,
    "sensor_error": false
  }
}
```

#### Contoh Perintah Kontrol (`incubator/esp32-01/command`):
- Memutar servo rak secara manual:
  ```json
  {"cmd": "TURN_SERVO"}
  ```
- Mematikan bunyi buzzer sementara:
  ```json
  {"cmd": "MUTE_ALARM"}
  ```
- Mengubah mode operasi sistem:
  ```json
  {"cmd": "SET_MODE", "value": "AUTO"}
  ```
  *(atau `"value": "MANUAL"`)*

---

## 📁 Struktur Direktori

```text
smart-egg-incubator/
├── .gitignore               # Konfigurasi pengabaian file sampah & sistem
├── index.html               # Halaman redirect root untuk hosting GitHub Pages
├── README.md                # Dokumentasi lengkap proyek
├── firmware/
│   ├── smart_incubator.ino  # Kode sumber firmware ESP32 (Arduino C++)
│   ├── diagram.json         # Konfigurasi rangkaian simulator Wokwi
│   └── libraries.txt        # Daftar library dependency Wokwi
└── dashboard/
    ├── index.html           # Antarmuka Web Dashboard EGG-GUARD IoT
    ├── style.css            # Desain tema Dark Slate (#0F172A & #1E293B)
    └── app.js               # Klien MQTT.js WSS & visualisasi Chart.js
```

---

## 🛠️ Panduan Menjalankan Simulasi di Wokwi

### Opsi A: Menggunakan VS Code (Ekstensi Wokwi Simulator)
1. Pasang ekstensi **Wokwi Simulator** di Visual Studio Code.
2. Buka workspace proyek ini.
3. Buka file `firmware/diagram.json` atau `firmware/smart_incubator.ino`.
4. Tekan tombol `F1`, ketik dan pilih `Wokwi: Start Simulator`.
5. ESP32 akan menyala, menghubungkan WiFi simulasi (`Wokwi-GUEST`), dan mulai mem-publish telemetri ke broker EMQX.

### Opsi B: Menggunakan Web Wokwi (wokwi.com)
1. Kunjungi [https://wokwi.com](https://wokwi.com) dan buat proyek baru dengan target **ESP32**.
2. Salin isi dari:
   - `firmware/smart_incubator.ino` ke tab sketch utama.
   - `firmware/diagram.json` ke tab diagram simulator.
   - `firmware/libraries.txt` ke tab pustaka library.
3. Klik tombol **Play (Hijau)** untuk memulai simulasi.

---

## 🌐 Panduan Mengakses Web Dashboard

### Opsi A: Akses Live GitHub Pages
Buka URL hosting GitHub Pages:
👉 **[https://rahmatnug.github.io/smart-egg-incubator-iot/](https://rahmatnug.github.io/smart-egg-incubator-iot/)**

### Opsi B: Akses Lokal di Komputer
1. Buka file `dashboard/index.html` langsung dengan klik ganda di file manager untuk membuka di browser (Chrome, Edge, Firefox, dll).
2. Atau gunakan ekstensi VS Code **Live Server** pada folder proyek.
3. Dashboard akan langsung terhubung ke broker EMQX via WSS (`wss://broker.emqx.io:8084/mqtt`) dan memperbarui data secara instan saat simulasi ESP32 berjalan.

---

## 📄 Lisensi
Proyek ini dibuat untuk tujuan edukasi dan pengembangan sistem Internet of Things (IoT). Bebas digunakan dan dimodifikasi untuk kebutuhan riset dan pembelajaran.
