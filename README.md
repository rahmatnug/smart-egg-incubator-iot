# EGG-GUARD IoT - Smart Egg Incubator v2.0 (UTS Edition)

[![GitHub Pages](https://img.shields.io/badge/Hosted%20on-GitHub%20Pages-blue?logo=github)](https://rahmatnug.github.io/smart-egg-incubator-iot/)
[![Platform: ESP32](https://img.shields.io/badge/Platform-ESP32%20DevKit%20v4-orange?logo=espressif)](https://www.espressif.com/)
[![Simulator: Wokwi](https://img.shields.io/badge/Simulator-Wokwi-25c2a0?logo=webassembly)](https://wokwi.com)
[![Protocol: MQTT](https://img.shields.io/badge/Protocol-MQTT%20%7C%20EMQX-654FF0)](https://www.emqx.io)

Sistem pemantauan dan kontrol inkubator telur cerdas (*Smart Egg Incubator*) berbasis **ESP32 DevKit v4** dan protokol komunikasi **MQTT (EMQX)**. Sistem ini menggunakan arsitektur *non-blocking* dengan `millis()` untuk menjaga stabilitas pembacaan sensor dan pengendalian aktuator tanpa delay pemblokir, serta dilengkapi Web Dashboard modern bertema *Dark Slate* yang dapat diakses langsung secara real-time via GitHub Pages.

---

## 📋 Daftar Isi
- [Fitur Utama & Logika Hardware](#-fitur-utama--logika-hardware)
- [Sakelar Konfigurasi Simulasi vs Hardware Fisik](#-sakelar-konfigurasi-simulasi-vs-hardware-fisik)
- [Spesifikasi Pinout Hardware ESP32](#-spesifikasi-pinout-hardware-esp32)
- [Logika Kontrol Suhu Hysteresis](#-logika-kontrol-suhu-hysteresis)
- [Protokol & Arsitektur MQTT](#-protokol--arsitektur-mqtt)
- [Struktur Direktori](#-struktur-direktori)
- [Panduan Menjalankan Simulasi di Wokwi](#-panduan-menjalankan-simulasi-di-wokwi)
- [Panduan Mengakses Web Dashboard](#-panduan-mengakses-web-dashboard)
- [Lisensi](#-lisensi)

---

## 🚀 Fitur Utama & Logika Hardware

1. **Kontrol Iklim Presisi Berbasis Hysteresis**:
   - **Pemanas Lampu (Relay GPIO 18, active-LOW)**: Aktif saat suhu `< 37.0°C` dan mati saat suhu `>= 37.5°C`.
   - **Kipas Pendingin DC (Relay GPIO 27, active-LOW)**: Aktif saat suhu `> 38.5°C` dan mati saat suhu `<= 38.0°C` (histeresis 0.5°C).
   - **Zona Ideal Aman**: Suhu `37.5°C s.d 38.0°C` (Pemanas & Kipas Standby/OFF).
   - **Toleransi Kegagalan Sensor (DHT22 GPIO 4)**: Toleransi gagal berturut-turut hingga 3 kali. Jika pembacaan gagal `>= 3` kali, sistem secara otomatis mematikan pemanas dan menyalakan kipas sirkulasi demi keselamatan telur.

2. **Pembalik Rak Telur 3-Posisi (Servo MG90S GPIO 13)**:
   - Rak telur berputar mengikuti siklus 3 arah: **Tengah (90°) ➔ Kiri (45°) ➔ Tengah (90°) ➔ Kanan (135°)**.
   - Interval rotasi otomatis: 10 detik (mode simulasi Wokwi) atau 3 jam (`10800000 ms` untuk implementasi fisik).
   - Tombol manual *"Putar Rak Sekarang"* tersedia di dashboard via MQTT.

3. **Keamanan Pintu Inkubator (LDR DO GPIO 34)**:
   - Memantau kebocoran cahaya luar menggunakan pin digital `DO` (`LOW` saat terang/pintu terbuka).
   - Jika pintu terbuka, sistem langsung menyalakan buzzer alarm, memperbarui LCD, dan mengirim status bahaya ke dashboard.

4. **Deteksi Gerakan Penetasan Anak Ayam (PIR HC-SR501 GPIO 14)**:
   - Sensor PIR mendeteksi pergerakan anak ayam yang baru menetas dari cangkang.
   - Status penetasan bersifat *latched* (`chick_hatched = true`) dan memunculkan banner perayaan emas di web dashboard hingga pengguna menekan tombol *"Reset Status Penetasan"*.

5. **Sistem Alarm & Remote Mute**:
   - Buzzer aktif saat pintu terbuka atau suhu di luar rentang aman, dilengkapi tombol *Mute Alarm* jarak jauh dari dashboard.

---

## ⚙️ Sakelar Konfigurasi Simulasi vs Hardware Fisik

Pada baris awal kode `firmware/smart_egg_incubator_UTS.ino` terdapat sakelar `#define USE_WOKWI`:

```cpp
// Set 'true' untuk simulasi Wokwi (WiFi "Wokwi-GUEST", interval putar rak 10 detik)
// Set 'false' untuk alat fisik (WiFi "vivo", interval putar rak 3 jam)
#define USE_WOKWI true
```

| Parameter | `#define USE_WOKWI true` (Simulasi) | `#define USE_WOKWI false` (Hardware Fisik) |
| :--- | :--- | :--- |
| **SSID Wi-Fi** | `"Wokwi-GUEST"` | `"vivo"` |
| **Password Wi-Fi** | `""` (kosong) | `"DDDDDDDD"` |
| **Interval Putar Rak** | `10000 ms` (10 detik) | `10800000 ms` (3 jam) |

---

## 🔌 Spesifikasi Pinout Hardware ESP32

Konfigurasi pinout resmi firmware `smart_egg_incubator_UTS.ino`:

| Komponen Hardware | Pin ESP32 | Tipe Sinyal | Keterangan & Peran Sistem |
| :--- | :--- | :--- | :--- |
| **Sensor Suhu & RH (DHT22)** | **GPIO 4** | Digital (Bidireksional) | Suhu ideal 37.0°C–38.5°C; batas toleransi gagal 3x |
| **Sensor Gerak PIR (HC-SR501)** | **GPIO 14** | Digital Input | Deteksi gerakan anak ayam yang menetas (`HIGH`) |
| **Sensor Cahaya LDR** | **GPIO 34** | Digital Input (Pin DO) | `LOW` = Cahaya masuk (Pintu terbuka) |
| **Relay Lampu Pemanas** | **GPIO 18** | Digital Output (Active-LOW) | ON saat `< 37.0°C`, OFF saat `>= 37.5°C` |
| **Relay Kipas Pendingin** | **GPIO 27** | Digital Output (Active-LOW) | ON saat `> 38.5°C`, OFF saat `<= 38.0°C` |
| **Servo MG90S Pemutar Rak** | **GPIO 13** | PWM Output (50 Hz) | 3-Posisi: Kiri (45°), Tengah (90°), Kanan (135°) |
| **Buzzer Alarm** | **GPIO 17** | Audio / Tone | Bunyi saat pintu terbuka / suhu abnormal |
| **LCD 16x2 I2C (SDA)** | **GPIO 21** | I2C Data | Alamat I2C otomatis (`0x27`), menampilkan T, H, L, K |
| **LCD 16x2 I2C (SCL)** | **GPIO 22** | I2C Clock | Bus I2C bersama (Wire Library) |

---

## 🌡️ Logika Kontrol Suhu Hysteresis

```text
       Suhu Dingin            Rentang Ideal             Suhu Panas
 < 37.0°C         37.0° - 37.5°C     37.5° - 38.0°C     38.0° - 38.5°C       > 38.5°C
────┬──────────────────┬───────────────────┬──────────────────┬──────────────────┬────
    │   Pemanas ON     │ Pemanas Berlanjut │ Keduanya STANDBY │ Kipas Siaga Mati │ Kipas ON
    │ (Relay 18 LOW)   │ (Hingga >= 37.5°) │ (Suhu Sempurna)  │ (Histeresis 0.5) │ (Relay 27 LOW)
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
    "temperature": 37.2,
    "humidity": 56.0,
    "ldr_raw": 1,
    "pir_motion": false
  },
  "actuators": {
    "heater_relay": false,
    "cooling_fan": false,
    "servo_angle": 90,
    "servo_position": "TENGAH",
    "buzzer_alarm": false,
    "alarm_muted": false,
    "mute_remaining": 0
  },
  "diagnostics": {
    "system_state": "OPTIMAL",
    "door_open": false,
    "hatch_monitor_enabled": true,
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
- Menghidupkan/mematikan lampu pemanas manual (Mode MANUAL):
  ```json
  {"cmd": "SET_HEATER", "value": true}
  ```
- Menghidupkan/mematikan kipas pendingin manual (Mode MANUAL):
  ```json
  {"cmd": "SET_FAN", "value": true}
  ```
- Mengaktifkan/menonaktifkan sensor monitoring penetasan PIR:
  ```json
  {"cmd": "SET_HATCH_MONITOR", "value": true}
  ```
- Mereset status penetasan anak ayam (*hatch latch*):
  ```json
  {"cmd": "RESET_HATCH"}
  ```
- Mematikan bunyi buzzer selama 30 detik (*timed mute*):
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
├── index.html                       # Halaman redirect root untuk GitHub Pages
├── README.md                        # Dokumentasi lengkap proyek
├── firmware/
│   ├── smart_egg_incubator_UTS.ino  # Kode sumber firmware ESP32 UTS (Arduino C++)
│   ├── diagram.json                 # Konfigurasi rangkaian simulator Wokwi
│   └── libraries.txt                # Daftar library dependency Wokwi
└── dashboard/
    ├── index.html                   # Antarmuka Web Dashboard (4 KPI Cards)
    ├── style.css                    # Desain tema Dark Slate (#0F172A & #1E293B)
    └── app.js                       # Klien MQTT.js WSS & visualisasi Chart.js
```

---

## 🛠️ Panduan Menjalankan Simulasi di Wokwi

### Opsi A: Menggunakan VS Code (Ekstensi Wokwi Simulator)
1. Pasang ekstensi **Wokwi Simulator** di Visual Studio Code.
2. Buka folder proyek ini di VS Code.
3. Buka file `firmware/diagram.json` atau `firmware/smart_egg_incubator_UTS.ino`.
4. Tekan tombol `F1`, ketik dan pilih `Wokwi: Start Simulator`.
5. ESP32 akan menyala, menghubungkan WiFi simulasi (`Wokwi-GUEST`), dan mulai mem-publish telemetri ke broker EMQX.

### Opsi B: Menggunakan Web Wokwi (wokwi.com)
1. Kunjungi [https://wokwi.com](https://wokwi.com) dan buat proyek baru dengan target **ESP32**.
2. Salin isi dari:
   - `firmware/smart_egg_incubator_UTS.ino` ke tab sketch utama.
   - `firmware/diagram.json` ke tab diagram simulator.
   - `firmware/libraries.txt` ke tab pustaka library.
3. Klik tombol **Play (Hijau)** untuk memulai simulasi.

---

## 🌐 Panduan Mengakses Web Dashboard

1. **Akses Daring (GitHub Pages)**:
   Buka URL: [https://rahmatnug.github.io/smart-egg-incubator-iot/](https://rahmatnug.github.io/smart-egg-incubator-iot/)
2. **Akses Lokal**:
   - Buka file `dashboard/index.html` langsung di browser Chrome/Edge, atau jalankan menggunakan ekstensi *Live Server*.
3. **Interaksi Real-Time**:
   - Dashboard akan otomatis terhubung ke broker EMQX via WSS port 8084.
   - Data suhu, kelembapan, status pintu, dan penetasan akan diperbarui secara real-time setiap 2 detik.
   - Gunakan tombol interaktif untuk memutar rak telur, mematikan alarm, atau mereset notifikasi penetasan.

---

## 📄 Lisensi

Proyek ini dirilis di bawah lisensi MIT. Silakan gunakan dan kembangkan untuk keperluan edukasi, riset, maupun budidaya unggas mandiri.
