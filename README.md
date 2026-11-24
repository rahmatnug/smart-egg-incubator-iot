# EGG-GUARD IoT - Smart Egg Incubator v2.0

[![GitHub Pages](https://img.shields.io/badge/Hosted%20on-GitHub%20Pages-blue?logo=github)](https://rahmatnug.github.io/smart-egg-incubator-iot/)
[![Platform: ESP32](https://img.shields.io/badge/Platform-ESP32%20DevKit%20v4-orange?logo=espressif)](https://www.espressif.com/)
[![Simulator: Wokwi](https://img.shields.io/badge/Simulator-Wokwi-25c2a0?logo=webassembly)](https://wokwi.com)
[![Protocol: MQTT](https://img.shields.io/badge/Protocol-MQTT%20%7C%20EMQX-654FF0)](https://www.emqx.io)

Sistem pemantauan dan kontrol inkubator telur cerdas (*Smart Egg Incubator*) generasi ke-2 berbasis **ESP32 DevKit v4** dan protokol komunikasi **MQTT (EMQX)**. Sistem ini menggunakan arsitektur *non-blocking* dengan `millis()` untuk menjaga stabilitas pembacaan sensor dan pengendalian aktuator tanpa delay pemblokir, serta dilengkapi Web Dashboard modern bertema *Dark Slate* yang dapat diakses langsung secara real-time via GitHub Pages.

---

## 📋 Daftar Isi
- [Fitur Utama v2.0](#-fitur-utama-v20)
- [Spesifikasi Pinout Hardware ESP32](#-spesifikasi-pinout-hardware-esp32)
- [Logika Kontrol Sistem](#-logika-kontrol-sistem)
- [Protokol & Arsitektur MQTT](#-protokol--arsitektur-mqtt)
- [Struktur Direktori](#-struktur-direktori)
- [Panduan Menjalankan Simulasi di Wokwi](#-panduan-menjalankan-simulasi-di-wokwi)
- [Panduan Mengakses Web Dashboard](#-panduan-mengakses-web-dashboard)
- [Lisensi](#-lisensi)

---

## 🚀 Fitur Utama v2.0

1. **Kontrol Iklim Presisi Berbasis Hysteresis**:
   - Mencegah *chattering* (sakelar relay ON-OFF terlalu sering) pada pemanas dan kipas pendingin.
   - **Suhu < 37.0°C**: Relay Pemanas Lampu aktif (`ON`), Kipas pendingin mati (`OFF`).
   - **Suhu 38.0°C s.d 38.5°C**: Zona aman penetasan ideal. Baik Relay maupun Kipas dalam kondisi mati (`STANDBY`).
   - **Suhu > 38.5°C**: Relay Pemanas mati (`OFF`), Kipas pendingin DC aktif (`ON`).
   - **Batas Kritis**: Suhu ≤ 35.0°C atau ≥ 40.0°C memicu alarm bahaya.

2. **Pembalik Rak Telur 3-Posisi (Servo MG90S)**:
   - Rak telur berputar secara periodik mengikuti siklus 3 arah: **Tengah (90°) ➔ Kiri (45°) ➔ Tengah (90°) ➔ Kanan (135°)**.
   - Interval rotasi: 10 detik (mode simulasi Wokwi) dan disediakan konstanta 3 jam (`10800000 ms`) untuk implementasi peternakan nyata.
   - Tombol manual *"Putar Rak Sekarang"* tersedia di dashboard melalui perintah MQTT.

3. **Keamanan Pintu Inkubator (LDR Photoresistor)**:
   - Memantau kebocoran cahaya luar akibat pintu terbuka (`analogRead(GPIO 34) > 2500`).
   - Jika pintu terbuka, sistem langsung menyalakan buzzer alarm, LED alarm merah berkedip, menampilkan peringatan di LCD, dan mengirim notifikasi bahaya ke dashboard.

4. **Deteksi Gerakan Penetasan Anak Ayam (PIR HC-SR501)**:
   - Sensor gerak pasif infra-merah (PIR) pada **GPIO 27** mendeteksi pergerakan anak ayam yang baru menetas dari cangkang.
   - Status penetasan bersifat *latched* (`chick_hatched = true`) dan memunculkan banner perayaan emas di web dashboard hingga pengguna menekan tombol *"Reset Status Penetasan"*.

5. **Sistem Alarm Cerdas & Kontrol Jarak Jauh**:
   - Buzzer frekuensi 1000 Hz dan LED merah saat anomali atau pintu terbuka, dilengkapi fitur remote *Mute Alarm*.
   - Pergantian mode operasi (**AUTO** / **MANUAL**) secara instan melalui dashboard.

6. **Web Dashboard Real-Time (GitHub Pages)**:
   - Dibangun dengan Vanilla HTML5, CSS3, JavaScript, MQTT.js over Secure WebSocket (`wss://`), dan Chart.js dengan batas ambang batas hysteresis.

---

## 🔌 Spesifikasi Pinout Hardware ESP32

Mikrokontroler yang digunakan adalah **ESP32 DevKit v4**. Berikut konfigurasi pinout perkabelan resmi:

| Komponen Hardware | Pin ESP32 | Tipe Sinyal | Keterangan & Peran Sistem |
| :--- | :--- | :--- | :--- |
| **Sensor Suhu & RH (DHT22)** | **GPIO 15** | Digital (Bidireksional) | Suhu ideal 37.0°C–38.5°C; Kelembapan ideal 50%–60% |
| **Sensor Gerak PIR (HC-SR501)** | **GPIO 27** | Digital Input | Deteksi gerakan anak ayam yang menetas |
| **Sensor Cahaya LDR (Photoresistor AO)** | **GPIO 34** | Analog Input (ADC1) | Keamanan pintu (ADC > 2500 menandakan pintu terbuka) |
| **Relay 1 (Pemanas Lampu)** | **GPIO 26** | Digital Output | Aktif (`HIGH`) saat suhu < 37.0°C |
| **Kipas Pendingin DC (LED Biru)** | **GPIO 14** | Digital Output | Aktif (`HIGH`) saat suhu > 38.5°C |
| **Servo MG90S Pemutar Rak** | **GPIO 13** | PWM Output (50 Hz) | 3-Posisi: Kiri (45°), Tengah (90°), Kanan (135°) |
| **Buzzer Alarm** | **GPIO 19** | Audio / Tone (1000 Hz) | Bunyi saat pintu terbuka atau suhu kritis |
| **LED Alarm Kritis (Merah)** | **GPIO 25** | Digital Output | Berkedip saat kondisi alarm aktif |
| **LCD 16x2 I2C (SDA)** | **GPIO 21** | I2C Data | Alamat I2C `0x27`, menampilkan T, H, dan Status |
| **LCD 16x2 I2C (SCL)** | **GPIO 22** | I2C Clock | Bus I2C bersama (Wire Library) |

---

## ⚙️ Logika Kontrol Sistem

```mermaid
flowchart TD
    Start([Mulai Siklus Loop]) --> ReadSensors[Baca DHT22, LDR & PIR]
    ReadSensors --> CheckDoor{LDR > 2500?}
    CheckDoor -- Ya --> DoorAlert[door_open = true<br/>Buzzer & LED Alarm ON]
    CheckDoor -- Tidak --> DoorSafe[door_open = false]
    
    DoorSafe --> CheckPIR{PIR == HIGH?}
    CheckPIR -- Ya --> HatchTrigger[chick_hatched = true<br/>Latch status aktif]
    CheckPIR -- Tidak --> ClimateCheck
    DoorAlert --> ClimateCheck
    HatchTrigger --> ClimateCheck
    
    subgraph Kontrol_Hysteresis [Kontrol Iklim Hysteresis]
        ClimateCheck{Evaluasi Suhu}
        ClimateCheck -- "Suhu < 37.0°C" --> HeaterOn[Heater ON<br/>Kipas OFF]
        ClimateCheck -- "38.0°C <= Suhu <= 38.5°C" --> SafeZone[Heater OFF<br/>Kipas OFF (Aman)]
        ClimateCheck -- "Suhu > 38.5°C" --> FanOn[Heater OFF<br/>Kipas ON]
    end
    
    subgraph Siklus_Servo [Rotasi Rak 3-Posisi]
        ServoTimer{Interval 10 Detik?}
        ServoTimer -- Ya --> MoveServo[Tengah 90° ➔ Kiri 45° ➔ Tengah 90° ➔ Kanan 135°]
        ServoTimer -- Tidak --> SkipServo[Pertahankan Posisi]
    end
```

---

## 📡 Protokol & Arsitektur MQTT

- **Broker Publik**: `broker.emqx.io`
- **Port TCP (ESP32 Firmware)**: `1883`
- **Port Secure WebSocket (Web Dashboard)**: `8084` (`wss://broker.emqx.io:8084/mqtt`)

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
    "ldr_raw": 420,
    "pir_motion": false
  },
  "actuators": {
    "heater_relay": false,
    "cooling_fan": false,
    "servo_angle": 90,
    "servo_position": "TENGAH",
    "buzzer_alarm": false
  },
  "diagnostics": {
    "system_state": "OPTIMAL",
    "door_open": false,
    "chick_hatched": false,
    "sensor_error": false
  }
}
```

#### Contoh Perintah Kontrol (`incubator/esp32-01/command`):
- Memutar servo rak secara manual ke posisi berikutnya:
  ```json
  {"cmd": "TURN_SERVO"}
  ```
- Mereset status penetasan anak ayam (*hatch latch*):
  ```json
  {"cmd": "RESET_HATCH"}
  ```
- Mematikan bunyi buzzer sementara (*mute*):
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
├── README.md                # Dokumentasi lengkap proyek v2.0
├── firmware/
│   ├── smart_incubator.ino  # Kode sumber firmware ESP32 v2.0 (Arduino C++)
│   ├── diagram.json         # Konfigurasi rangkaian simulator Wokwi (+PIR sensor)
│   └── libraries.txt        # Daftar library dependency Wokwi
└── dashboard/
    ├── index.html           # Antarmuka Web Dashboard v2.0 (4 KPI Cards)
    ├── style.css            # Desain tema Dark Slate (#0F172A & #1E293B)
    └── app.js               # Klien MQTT.js WSS & visualisasi Chart.js
```

---

## 🛠️ Panduan Menjalankan Simulasi di Wokwi

### Opsi A: Menggunakan VS Code (Ekstensi Wokwi Simulator)
1. Pasang ekstensi **Wokwi Simulator** di Visual Studio Code.
2. Buka folder proyek ini di VS Code.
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

1. **Akses Daring (GitHub Pages)**:
   Buka URL: [https://rahmatnug.github.io/smart-egg-incubator-iot/](https://rahmatnug.github.io/smart-egg-incubator-iot/)
2. **Akses Lokal**:
   - Cukup buka file `dashboard/index.html` langsung di browser Chrome/Edge, atau jalankan menggunakan ekstensi *Live Server*.
3. **Interaksi**:
   - Dashboard akan otomatis terhubung ke broker EMQX via WSS port 8084.
   - Data suhu, kelembapan, status pintu, dan penetasan akan diperbarui secara real-time setiap 2 detik.
   - Gunakan tombol kontrol untuk memutar rak, mute alarm, atau reset status penetasan.

---

## 📄 Lisensi

Proyek ini dirilis di bawah lisensi MIT. Silakan gunakan dan kembangkan untuk keperluan edukasi, riset, maupun budidaya unggas mandiri.
