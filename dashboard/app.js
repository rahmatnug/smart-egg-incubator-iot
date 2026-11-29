/**
 * EGG-GUARD IoT - SMART EGG INCUBATOR DASHBOARD v2.1
 * Protocols: MQTT over WebSockets (wss://broker.emqx.io:8084/mqtt)
 * Hardware: ESP32 DevKit v4 (UTS Pinout: DHT22 GPIO 4, LDR GPIO 34, Relay Pemanas GPIO 18, Relay Kipas GPIO 27, Servo GPIO 13, PIR GPIO 14, Buzzer GPIO 17)
 * Features:
 *  - Manual/Auto Lamp & Fan Control
 *  - 30-Second Timed Mute Alarm Countdown
 *  - Hatching Monitor PIR Toggle (Day 1-17 Inactive vs Day 18-21 Active)
 *  - Real-Time Dual Line Chart with Hysteresis Threshold Lines
 */

// ================= CONFIGURATION =================
const MQTT_CONFIG = {
  host: 'broker.emqx.io',
  port: 8084,
  path: '/mqtt',
  protocol: 'wss',
  clientId: 'egg-guard-dash-' + Math.random().toString(16).substring(2, 8),
  topics: {
    status: 'incubator/esp32-01/status',       // LWT Status (ONLINE / OFFLINE)
    telemetry: 'incubator/esp32-01/telemetry', // Sensor & Actuator JSON v2.1
    command: 'incubator/esp32-01/command'      // Control Commands
  }
};

const CHART_MAX_POINTS = 25;

// ================= GLOBAL STATE =================
let mqttClient = null;
let telemetryChart = null;
let logCount = 0;

let lastState = {
  mode: null,
  heater: null,
  fan: null,
  servoAngle: null,
  servoPosition: null,
  buzzer: null,
  alarmMuted: null,
  muteRemaining: null,
  systemState: null,
  doorOpen: null,
  hatchMonitorEnabled: null,
  chickHatched: null,
  sensorError: null,
  deviceOnline: null
};

// ================= DOM ELEMENTS =================
const DOM = {
  // Banners
  banner: document.getElementById('criticalAlertBanner'),
  alertTitle: document.getElementById('alertTitle'),
  alertMessage: document.getElementById('alertMessage'),
  bannerMuteBtn: document.getElementById('bannerMuteBtn'),

  hatchBanner: document.getElementById('hatchBanner'),
  bannerResetHatchBtn: document.getElementById('bannerResetHatchBtn'),

  // Header Status
  brokerDot: document.getElementById('brokerDot'),
  brokerStatusText: document.getElementById('brokerStatusText'),
  deviceDot: document.getElementById('deviceDot'),
  deviceStatusText: document.getElementById('deviceStatusText'),
  modeText: document.getElementById('modeText'),
  lastSeenTime: document.getElementById('lastSeenTime'),

  // KPI 1: Temperature
  kpiTempCard: document.getElementById('kpiTempCard'),
  tempValue: document.getElementById('tempValue'),
  tempBadge: document.getElementById('tempBadge'),
  tempMeterFill: document.getElementById('tempMeterFill'),
  tempDiagnostic: document.getElementById('tempDiagnostic'),

  // KPI 2: Humidity
  kpiHumCard: document.getElementById('kpiHumCard'),
  humValue: document.getElementById('humValue'),
  humBadge: document.getElementById('humBadge'),
  humMeterFill: document.getElementById('humMeterFill'),
  humDiagnostic: document.getElementById('humDiagnostic'),

  // KPI 3: Door Security (LDR)
  kpiDoorCard: document.getElementById('kpiDoorCard'),
  doorValue: document.getElementById('doorValue'),
  doorBadge: document.getElementById('doorBadge'),
  doorStatusDisplay: document.getElementById('doorStatusDisplay'),
  doorIcon: document.getElementById('doorIcon'),
  doorStatusText: document.getElementById('doorStatusText'),
  doorDiagnostic: document.getElementById('doorDiagnostic'),

  // KPI 4: Chick Hatching (PIR)
  kpiHatchCard: document.getElementById('kpiHatchCard'),
  hatchBadge: document.getElementById('hatchBadge'),
  hatchStatusDisplay: document.getElementById('hatchStatusDisplay'),
  hatchIcon: document.getElementById('hatchIcon'),
  hatchStatusText: document.getElementById('hatchStatusText'),
  hatchActionWrap: document.getElementById('hatchActionWrap'),
  hatchDiagnostic: document.getElementById('hatchDiagnostic'),
  btnToggleHatchMonitor: document.getElementById('btnToggleHatchMonitor'),
  btnHatchMonitorText: document.getElementById('btnHatchMonitorText'),

  // Actuator: Heater Relay
  cardHeater: document.getElementById('cardHeater'),
  heaterStatusText: document.getElementById('heaterStatusText'),
  heaterBadge: document.getElementById('heaterBadge'),
  btnToggleHeater: document.getElementById('btnToggleHeater'),
  heaterLockHint: document.getElementById('heaterLockHint'),

  // Actuator: Cooling Fan
  cardFan: document.getElementById('cardFan'),
  fanIconSvg: document.getElementById('fanIconSvg'),
  fanStatusText: document.getElementById('fanStatusText'),
  fanBadge: document.getElementById('fanBadge'),
  btnToggleFan: document.getElementById('btnToggleFan'),
  fanLockHint: document.getElementById('fanLockHint'),

  // Actuator: Servo Tray (3-Posisi)
  cardServo: document.getElementById('cardServo'),
  servoAngleText: document.getElementById('servoAngleText'),
  servoPosLeft: document.getElementById('servoPosLeft'),
  servoPosCenter: document.getElementById('servoPosCenter'),
  servoPosRight: document.getElementById('servoPosRight'),
  btnTurnServo: document.getElementById('btnTurnServo'),

  // Actuator: Buzzer & Alarm
  cardBuzzer: document.getElementById('cardBuzzer'),
  buzzerIconSvg: document.getElementById('buzzerIconSvg'),
  buzzerStatusText: document.getElementById('buzzerStatusText'),
  btnMuteAlarm: document.getElementById('btnMuteAlarm'),
  btnMuteAlarmText: document.getElementById('btnMuteAlarmText'),

  // Mode Buttons
  btnModeAuto: document.getElementById('btnModeAuto'),
  btnModeManual: document.getElementById('btnModeManual'),

  // Activity Log
  logTableBody: document.getElementById('logTableBody'),
  emptyLogRow: document.getElementById('emptyLogRow'),
  logCounter: document.getElementById('logCounter')
};

// ================= INITIALIZATION =================
document.addEventListener('DOMContentLoaded', () => {
  initChart();
  initMQTT();

  if (DOM.bannerMuteBtn) {
    DOM.bannerMuteBtn.addEventListener('click', sendMuteAlarm);
  }
});

// ================= CHART SETUP (Chart.js) =================
function initChart() {
  const chartCanvas = document.getElementById('telemetryChart');
  if (!chartCanvas) return;
  const ctx = chartCanvas.getContext('2d');

  // Custom Plugin untuk Menggambar Garis Batas Ambang Hysteresis: 37.0°C (Pemanas ON), 37.5°C (Pemanas OFF), 38.5°C (Kipas ON)
  const thresholdLinesPlugin = {
    id: 'thresholdLinesPlugin',
    afterDraw: (chart) => {
      const yAxis = chart.scales['yTemp'];
      if (!yAxis) return;

      const ctx = chart.ctx;
      const chartArea = chart.chartArea;
      const thresholds = [
        { val: 37.0, label: 'Pemanas ON (37.0°C)', color: '#F59E0B' },
        { val: 37.5, label: 'Pemanas OFF (37.5°C)', color: '#10B981' },
        { val: 38.5, label: 'Kipas ON (38.5°C)', color: '#3B82F6' }
      ];

      thresholds.forEach(t => {
        const yPixel = yAxis.getPixelForValue(t.val);
        if (yPixel >= chartArea.top && yPixel <= chartArea.bottom) {
          ctx.save();
          ctx.beginPath();
          ctx.setLineDash([6, 6]);
          ctx.strokeStyle = t.color;
          ctx.lineWidth = 1.5;
          ctx.moveTo(chartArea.left, yPixel);
          ctx.lineTo(chartArea.right, yPixel);
          ctx.stroke();

          // Label threshold di sisi kanan
          ctx.fillStyle = t.color;
          ctx.font = '10px "JetBrains Mono", monospace';
          ctx.textAlign = 'right';
          ctx.fillText(t.label, chartArea.right - 8, yPixel - 4);
          ctx.restore();
        }
      });
    }
  };

  telemetryChart = new Chart(ctx, {
    type: 'line',
    data: {
      labels: [],
      datasets: [
        {
          label: 'Suhu (°C)',
          data: [],
          borderColor: '#EF4444',
          backgroundColor: 'rgba(239, 68, 68, 0.1)',
          borderWidth: 2.5,
          pointRadius: 3,
          pointHoverRadius: 6,
          pointBackgroundColor: '#EF4444',
          tension: 0.35,
          yAxisID: 'yTemp'
        },
        {
          label: 'Kelembapan (%)',
          data: [],
          borderColor: '#3B82F6',
          backgroundColor: 'rgba(59, 130, 246, 0.08)',
          borderWidth: 2.5,
          pointRadius: 3,
          pointHoverRadius: 6,
          pointBackgroundColor: '#3B82F6',
          tension: 0.35,
          yAxisID: 'yHum'
        }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: { duration: 300 },
      interaction: {
        mode: 'index',
        intersect: false
      },
      plugins: {
        legend: { display: false },
        tooltip: {
          backgroundColor: '#0F172A',
          titleColor: '#F8FAFC',
          bodyColor: '#94A3B8',
          borderColor: '#334155',
          borderWidth: 1,
          padding: 10,
          displayColors: true,
          bodyFont: { family: "'JetBrains Mono', monospace" }
        }
      },
      scales: {
        x: {
          grid: { color: 'rgba(51, 65, 85, 0.3)' },
          ticks: {
            color: '#64748B',
            font: { family: "'JetBrains Mono', monospace", size: 10 }
          }
        },
        yTemp: {
          type: 'linear',
          position: 'left',
          min: 32,
          max: 42,
          grid: { color: 'rgba(51, 65, 85, 0.35)' },
          ticks: {
            color: '#EF4444',
            font: { family: "'JetBrains Mono', monospace", size: 11 },
            callback: (val) => val.toFixed(1) + '°C'
          },
          title: {
            display: true,
            text: 'Suhu (°C)',
            color: '#EF4444',
            font: { weight: 'bold', size: 11 }
          }
        },
        yHum: {
          type: 'linear',
          position: 'right',
          min: 30,
          max: 85,
          grid: { drawOnChartArea: false },
          ticks: {
            color: '#3B82F6',
            font: { family: "'JetBrains Mono', monospace", size: 11 },
            callback: (val) => val.toFixed(0) + '%'
          },
          title: {
            display: true,
            text: 'Kelembapan (%)',
            color: '#3B82F6',
            font: { weight: 'bold', size: 11 }
          }
        }
      }
    },
    plugins: [thresholdLinesPlugin]
  });
}

function updateChart(timeLabel, temp, hum) {
  if (!telemetryChart) return;

  const labels = telemetryChart.data.labels;
  const tempData = telemetryChart.data.datasets[0].data;
  const humData = telemetryChart.data.datasets[1].data;

  labels.push(timeLabel);
  tempData.push(temp);
  humData.push(hum);

  if (labels.length > CHART_MAX_POINTS) {
    labels.shift();
    tempData.shift();
    humData.shift();
  }

  telemetryChart.update('none');
}

// ================= MQTT CONNECTION =================
function initMQTT() {
  const url = `${MQTT_CONFIG.protocol}://${MQTT_CONFIG.host}:${MQTT_CONFIG.port}${MQTT_CONFIG.path}`;
  console.log('[MQTT] Connecting to:', url);

  DOM.brokerStatusText.textContent = 'Connecting...';
  DOM.brokerDot.className = 'status-dot dot-amber';

  try {
    mqttClient = mqtt.connect(url, {
      clientId: MQTT_CONFIG.clientId,
      clean: true,
      connectTimeout: 8000,
      reconnectPeriod: 3000
    });

    mqttClient.on('connect', () => {
      console.log('[MQTT] Connected to EMQX Broker');
      DOM.brokerStatusText.textContent = 'EMQX Online';
      DOM.brokerDot.className = 'status-dot dot-green';

      addActivityLog('MQTT', 'CONNECTED', 'Terhubung ke broker wss://broker.emqx.io:8084/mqtt');

      // Subscribe topik Status LWT & Telemetri
      mqttClient.subscribe(MQTT_CONFIG.topics.status, { qos: 1 });
      mqttClient.subscribe(MQTT_CONFIG.topics.telemetry, { qos: 0 });
      console.log('[MQTT] Subscribed to:', MQTT_CONFIG.topics.status, MQTT_CONFIG.topics.telemetry);
    });

    mqttClient.on('message', (topic, payload) => {
      const msgStr = payload.toString();
      if (topic === MQTT_CONFIG.topics.status) {
        handleStatusMessage(msgStr);
      } else if (topic === MQTT_CONFIG.topics.telemetry) {
        handleTelemetryMessage(msgStr);
      }
    });

    mqttClient.on('error', (err) => {
      console.error('[MQTT Error]', err);
      DOM.brokerStatusText.textContent = 'Error';
      DOM.brokerDot.className = 'status-dot dot-red';
    });

    mqttClient.on('offline', () => {
      DOM.brokerStatusText.textContent = 'Offline';
      DOM.brokerDot.className = 'status-dot dot-red';
    });

    mqttClient.on('reconnect', () => {
      DOM.brokerStatusText.textContent = 'Reconnecting...';
      DOM.brokerDot.className = 'status-dot dot-amber';
    });

  } catch (err) {
    console.error('[MQTT Init Failed]', err);
    DOM.brokerStatusText.textContent = 'Init Failed';
    DOM.brokerDot.className = 'status-dot dot-red';
  }
}

// ================= STATUS (LWT) HANDLER =================
function handleStatusMessage(statusStr) {
  const status = statusStr.trim().toUpperCase();
  console.log('[MQTT LWT Status]', status);

  if (status === 'ONLINE') {
    DOM.deviceStatusText.textContent = 'ESP32 ONLINE';
    DOM.deviceDot.className = 'status-dot dot-green';
    if (lastState.deviceOnline !== true) {
      addActivityLog('MQTT', 'ONLINE', 'ESP32 terhubung dan siap beroperasi (LWT: ONLINE)');
      lastState.deviceOnline = true;
    }
  } else {
    DOM.deviceStatusText.textContent = 'ESP32 OFFLINE';
    DOM.deviceDot.className = 'status-dot dot-red';
    if (lastState.deviceOnline !== false) {
      addActivityLog('MQTT', 'OFFLINE', 'ESP32 terputus dari jaringan! (LWT: OFFLINE)');
      lastState.deviceOnline = false;
    }
  }
}

// ================= TELEMETRY HANDLER =================
function handleTelemetryMessage(jsonStr) {
  let data;
  try {
    data = JSON.parse(jsonStr);
  } catch (e) {
    console.error('[Telemetry] Invalid JSON:', jsonStr);
    return;
  }

  const now = new Date();
  const timeLabel = now.toTimeString().split(' ')[0];
  DOM.lastSeenTime.textContent = timeLabel;

  // Pastikan status ESP32 dianggap ONLINE jika telemetri masuk
  if (lastState.deviceOnline !== true) {
    DOM.deviceStatusText.textContent = 'ESP32 ONLINE';
    DOM.deviceDot.className = 'status-dot dot-green';
    lastState.deviceOnline = true;
  }

  const mode = data.mode || 'AUTO';
  const sensors = data.sensors || {};
  const actuators = data.actuators || {};
  const diag = data.diagnostics || {};

  const temp = parseFloat(sensors.temperature);
  const hum = parseFloat(sensors.humidity);
  const ldr = (sensors.ldr_raw !== undefined) ? parseInt(sensors.ldr_raw, 10) : 1;
  const pirMotion = !!sensors.pir_motion;

  const heaterRelay = !!actuators.heater_relay;
  const coolingFan = !!actuators.cooling_fan;
  const servoAngle = parseInt(actuators.servo_angle, 10) || 90;
  const servoPosition = actuators.servo_position || 'TENGAH';
  const buzzerAlarm = !!actuators.buzzer_alarm;
  const alarmMuted = !!actuators.alarm_muted;
  const muteRemaining = (actuators.mute_remaining !== undefined) ? parseInt(actuators.mute_remaining, 10) : 0;

  const systemState = diag.system_state || 'OPTIMAL';
  const doorOpen = !!diag.door_open;
  const hatchMonitorEnabled = !!diag.hatch_monitor_enabled;
  const chickHatched = !!diag.chick_hatched;
  const sensorError = !!diag.sensor_error;

  // 1. UPDATE MODE UI & DETECT CHANGE
  updateModeUI(mode);
  if (lastState.mode !== null && lastState.mode !== mode) {
    addActivityLog('MODE', mode, `Mode operasi inkubator diubah menjadi ${mode}`);
  }
  lastState.mode = mode;

  // 2. UPDATE KPI 1: SUHU (HYSTERESIS UTS: 37.0 - 38.5°C)
  updateTempKPI(temp, systemState, sensorError);

  // 3. UPDATE KPI 2: KELEMBAPAN (IDEAL: 50% - 60%)
  updateHumKPI(hum, sensorError);

  // 4. UPDATE KPI 3: KEAMANAN PINTU (LDR DIGITAL DO / ANALOG)
  updateDoorKPI(ldr, doorOpen);

  // 5. UPDATE KPI 4: MONITOR PENETASAN (PIR HC-SR501)
  updateHatchKPI(pirMotion, chickHatched, hatchMonitorEnabled);

  // 6. UPDATE CHART
  if (!isNaN(temp) && !isNaN(hum)) {
    updateChart(timeLabel, temp, hum);
  }

  // 7. UPDATE PANEL AKTUATOR (Relay, Fan, Servo, Buzzer Countdown, Manual Toggles)
  updateActuatorsUI(heaterRelay, coolingFan, servoAngle, servoPosition, buzzerAlarm, systemState, doorOpen, alarmMuted, muteRemaining, mode);

  // 8. DYNAMIC CRITICAL ALERT & HATCH BANNERS
  updateAlertBanner(temp, doorOpen, sensorError, systemState);
  updateHatchBanner(chickHatched);

  // 9. LOG PERUBAHAN EVENT PENTING
  if (lastState.heater !== null && lastState.heater !== heaterRelay) {
    addActivityLog('HEATER', heaterRelay ? 'ON' : 'OFF',
      heaterRelay ? `Lampu pemanas aktif (${mode === 'MANUAL' ? 'Kontrol Manual' : 'Suhu < 37.0°C'})` : `Lampu pemanas mati (${mode === 'MANUAL' ? 'Kontrol Manual' : 'Suhu >= 37.5°C'})`);
  }
  lastState.heater = heaterRelay;

  if (lastState.fan !== null && lastState.fan !== coolingFan) {
    addActivityLog('FAN', coolingFan ? 'ON' : 'OFF',
      coolingFan ? `Kipas pendingin DC aktif (${mode === 'MANUAL' ? 'Kontrol Manual' : 'Suhu > 38.5°C'})` : `Kipas pendingin DC mati (${mode === 'MANUAL' ? 'Kontrol Manual' : 'Suhu <= 38.0°C'})`);
  }
  lastState.fan = coolingFan;

  if (lastState.servoPosition !== null && (lastState.servoPosition !== servoPosition || lastState.servoAngle !== servoAngle)) {
    addActivityLog('SERVO', `${servoPosition} (${servoAngle}°)`, `Rak telur berpindah ke posisi ${servoPosition} sudut ${servoAngle}°`);
  }
  lastState.servoAngle = servoAngle;
  lastState.servoPosition = servoPosition;

  if (lastState.doorOpen !== null && lastState.doorOpen !== doorOpen) {
    if (doorOpen) {
      addActivityLog('DOOR', 'TERBUKA', `PERINGATAN! Pintu terbuka (LDR: ${ldr}). Buzzer alarm aktif!`);
    } else {
      addActivityLog('DOOR', 'TERTUTUP', `Pintu ditutup rapat kembali (LDR: ${ldr}). Sistem aman.`);
    }
  }
  lastState.doorOpen = doorOpen;

  if (lastState.hatchMonitorEnabled !== null && lastState.hatchMonitorEnabled !== hatchMonitorEnabled) {
    addActivityLog('HATCH', hatchMonitorEnabled ? 'MONITOR ON' : 'MONITOR OFF',
      hatchMonitorEnabled ? 'Monitoring penetasan PIR diaktifkan (Hari 18-21)' : 'Monitoring penetasan PIR dinonaktifkan (Hari 1-17)');
  }
  lastState.hatchMonitorEnabled = hatchMonitorEnabled;

  if (lastState.chickHatched !== null && lastState.chickHatched !== chickHatched) {
    if (chickHatched) {
      addActivityLog('HATCH', 'MENETAS 🐣', 'KABAR GEMBIRA! Sensor PIR HC-SR501 mendeteksi gerakan anak ayam yang menetas!');
    } else {
      addActivityLog('HATCH', 'RESET', 'Status deteksi penetasan anak ayam telah di-reset ke kondisi awal.');
    }
  }
  lastState.chickHatched = chickHatched;

  if (lastState.alarmMuted !== null && lastState.alarmMuted !== alarmMuted) {
    if (alarmMuted) {
      addActivityLog('ALARM', 'MUTED 30s', 'Buzzer di-mute sementara selama 30 detik');
    } else {
      addActivityLog('ALARM', 'UNMUTED', 'Durasi mute 30 detik berakhir, alarm siaga kembali');
    }
  }
  lastState.alarmMuted = alarmMuted;
  lastState.muteRemaining = muteRemaining;

  if (lastState.systemState !== null && lastState.systemState !== systemState) {
    addActivityLog('SYSTEM', systemState, `Status sistem inkubator berubah menjadi ${systemState} (T: ${temp}°C, H: ${hum}%)`);
  }
  lastState.systemState = systemState;
}

// ================= KPI UPDATERS =================
function updateTempKPI(temp, systemState, isError) {
  if (isError || isNaN(temp)) {
    DOM.tempValue.textContent = 'ERR';
    DOM.tempBadge.textContent = 'ERROR';
    DOM.tempBadge.className = 'kpi-badge badge-danger';
    DOM.tempDiagnostic.textContent = 'Sensor DHT22 gagal terbaca (Batas toleransi tercapai)';
    DOM.tempMeterFill.style.width = '0%';
    return;
  }

  DOM.tempValue.textContent = temp.toFixed(1);

  const percent = Math.min(Math.max(((temp - 32) / 10) * 100, 0), 100);
  DOM.tempMeterFill.style.width = percent + '%';

  if (temp <= 35.0 || temp >= 40.0) {
    DOM.tempBadge.textContent = 'KRITIS';
    DOM.tempBadge.className = 'kpi-badge badge-danger';
    DOM.tempMeterFill.className = 'meter-fill fill-amber';
    DOM.tempDiagnostic.textContent = temp <= 35.0 ? 'Suhu terlalu dingin (<=35.0°C)!' : 'Suhu terlalu panas (>=40.0°C)!';
  } else if (temp < 37.0) {
    DOM.tempBadge.textContent = 'HEATING';
    DOM.tempBadge.className = 'kpi-badge badge-heating';
    DOM.tempMeterFill.className = 'meter-fill fill-amber';
    DOM.tempDiagnostic.textContent = 'Suhu < 37.0°C, pemanas aktif';
  } else if (temp >= 37.0 && temp < 37.5) {
    DOM.tempBadge.textContent = 'HEATING';
    DOM.tempBadge.className = 'kpi-badge badge-heating';
    DOM.tempMeterFill.className = 'meter-fill fill-amber';
    DOM.tempDiagnostic.textContent = 'Pemanasan berlanjut hingga target 37.5°C';
  } else if (temp > 38.5) {
    DOM.tempBadge.textContent = 'COOLING';
    DOM.tempBadge.className = 'kpi-badge badge-cooling';
    DOM.tempMeterFill.className = 'meter-fill fill-blue';
    DOM.tempDiagnostic.textContent = 'Suhu > 38.5°C, pendinginan aktif';
  } else {
    DOM.tempBadge.textContent = 'OPTIMAL';
    DOM.tempBadge.className = 'kpi-badge badge-optimal';
    DOM.tempMeterFill.className = 'meter-fill';
    DOM.tempDiagnostic.textContent = 'Zona aman ideal: Pemanas & Kipas OFF';
  }
}

function updateHumKPI(hum, isError) {
  if (isError || isNaN(hum)) {
    DOM.humValue.textContent = 'ERR';
    DOM.humBadge.textContent = 'ERROR';
    DOM.humBadge.className = 'kpi-badge badge-danger';
    DOM.humDiagnostic.textContent = 'Sensor kelembapan tidak valid';
    DOM.humMeterFill.style.width = '0%';
    return;
  }

  DOM.humValue.textContent = hum.toFixed(1);
  const percent = Math.min(Math.max(((hum - 20) / 70) * 100, 0), 100);
  DOM.humMeterFill.style.width = percent + '%';

  if (hum < 50.0) {
    DOM.humBadge.textContent = 'RENDAH';
    DOM.humBadge.className = 'kpi-badge badge-heating';
    DOM.humDiagnostic.textContent = 'Udara kering, perlu air tambahan';
  } else if (hum > 60.0) {
    DOM.humBadge.textContent = 'TINGGI';
    DOM.humBadge.className = 'kpi-badge badge-cooling';
    DOM.humDiagnostic.textContent = 'Kelembapan di atas batas ideal 60%';
  } else {
    DOM.humBadge.textContent = 'OPTIMAL';
    DOM.humBadge.className = 'kpi-badge badge-optimal';
    DOM.humDiagnostic.textContent = 'Kelembapan ideal untuk cangkang (50% - 60%)';
  }
}

function updateDoorKPI(ldr, doorOpen) {
  if (ldr === 0 || ldr === 1) {
    DOM.doorValue.textContent = `DO: ${ldr}`;
  } else {
    DOM.doorValue.textContent = isNaN(ldr) ? '----' : `${ldr}`;
  }

  if (doorOpen) {
    DOM.kpiDoorCard.classList.add('door-open');
    DOM.doorBadge.textContent = 'TERBUKA!';
    DOM.doorBadge.className = 'kpi-badge badge-danger';
    DOM.doorIcon.textContent = '🚨';
    DOM.doorStatusText.textContent = 'PINTU TERBUKA!';
    DOM.doorStatusText.style.color = '#EF4444';
    DOM.doorDiagnostic.textContent = (ldr === 0 || ldr === 1)
      ? 'Sinyal DO: LOW (0) Cahaya Luar Masuk!'
      : `Panas bocor keluar! Nilai: ${ldr}`;
  } else {
    DOM.kpiDoorCard.classList.remove('door-open');
    DOM.doorBadge.textContent = 'AMAN';
    DOM.doorBadge.className = 'kpi-badge badge-optimal';
    DOM.doorIcon.textContent = '🔒';
    DOM.doorStatusText.textContent = 'PINTU TERTUTUP (AMAN)';
    DOM.doorStatusText.style.color = '#10B981';
    DOM.doorDiagnostic.textContent = (ldr === 0 || ldr === 1)
      ? 'Sinyal DO: HIGH (1) Ruang Gelap Aman'
      : `Ruang gelap/tertutup: ${ldr} ADC`;
  }
}

function updateHatchKPI(pirMotion, chickHatched, hatchMonitorEnabled) {
  // Update Tombol Sakelar Monitoring Penetasan
  if (DOM.btnToggleHatchMonitor && DOM.btnHatchMonitorText) {
    if (hatchMonitorEnabled) {
      DOM.btnToggleHatchMonitor.classList.add('active');
      DOM.btnHatchMonitorText.textContent = 'Monitoring: AKTIF';
    } else {
      DOM.btnToggleHatchMonitor.classList.remove('active');
      DOM.btnHatchMonitorText.textContent = 'Monitoring: NONAKTIF';
    }
  }

  if (!hatchMonitorEnabled) {
    // Mode Nonaktif (Hari 1-17)
    DOM.kpiHatchCard.classList.remove('chick-hatched');
    DOM.hatchBadge.textContent = 'NONAKTIF';
    DOM.hatchBadge.className = 'kpi-badge badge-off';
    DOM.hatchIcon.textContent = '⏸️';
    DOM.hatchStatusText.textContent = 'NONAKTIF (HARI 1-17)';
    DOM.hatchStatusText.style.color = '#94A3B8';
    DOM.hatchDiagnostic.textContent = 'PIR dimatikan selama masa pengeraman biasa';
    if (DOM.hatchActionWrap) DOM.hatchActionWrap.style.display = 'none';
  } else {
    // Mode Aktif (Hari 18-21 atau pengujian)
    if (chickHatched) {
      DOM.kpiHatchCard.classList.add('chick-hatched');
      DOM.hatchBadge.textContent = 'MENETAS! 🐣';
      DOM.hatchBadge.className = 'kpi-badge badge-hatched';
      DOM.hatchIcon.textContent = '🐣';
      DOM.hatchStatusText.textContent = 'ANAK AYAM MENETAS! 🐣';
      DOM.hatchStatusText.style.color = '#F59E0B';
      DOM.hatchDiagnostic.textContent = 'Gerakan terkonfirmasi berkelanjutan > 4 detik!';
      if (DOM.hatchActionWrap) DOM.hatchActionWrap.style.display = 'block';
    } else {
      DOM.kpiHatchCard.classList.remove('chick-hatched');
      DOM.hatchBadge.textContent = pirMotion ? 'GERAKAN' : 'AKTIF';
      DOM.hatchBadge.className = pirMotion ? 'kpi-badge badge-heating' : 'kpi-badge badge-optimal';
      DOM.hatchIcon.textContent = '🥚';
      DOM.hatchStatusText.textContent = 'MONITORING (HARI 18-21)';
      DOM.hatchStatusText.style.color = '#6EE7B7';
      DOM.hatchDiagnostic.textContent = 'Filter servo 5s · Konfirmasi gerakan 4s';
      if (DOM.hatchActionWrap) DOM.hatchActionWrap.style.display = 'none';
    }
  }
}

// ================= ACTUATORS UPDATER =================
function updateActuatorsUI(heater, fan, servoAngle, servoPosition, buzzer, systemState, doorOpen, alarmMuted, muteRemaining, mode) {
  const isManual = (mode === 'MANUAL');

  // 1. Heater Relay Card & Toggle Button
  if (heater) {
    DOM.cardHeater.classList.add('active-heater');
    DOM.heaterStatusText.textContent = 'HEATING / ON';
    DOM.heaterBadge.textContent = 'ON';
    DOM.heaterBadge.className = 'actuator-state-badge badge-on';
  } else {
    DOM.cardHeater.classList.remove('active-heater');
    DOM.heaterStatusText.textContent = 'STANDBY / OFF';
    DOM.heaterBadge.textContent = 'OFF';
    DOM.heaterBadge.className = 'actuator-state-badge badge-off';
  }

  if (DOM.btnToggleHeater && DOM.heaterLockHint) {
    if (isManual) {
      DOM.btnToggleHeater.disabled = false;
      DOM.btnToggleHeater.title = heater ? 'Klik untuk mematikan pemanas' : 'Klik untuk menyalakan pemanas';
      DOM.btnToggleHeater.className = heater ? 'btn-toggle-manual btn-turn-off' : 'btn-toggle-manual btn-turn-on';
      DOM.btnToggleHeater.textContent = heater ? 'Matikan Pemanas' : 'Nyalakan Pemanas';
      DOM.heaterLockHint.textContent = 'Kontrol Manual Aktif';
      DOM.heaterLockHint.className = 'manual-lock-hint unlocked';
    } else {
      DOM.btnToggleHeater.disabled = true;
      DOM.btnToggleHeater.title = 'Terkunci di Mode AUTO';
      DOM.btnToggleHeater.className = 'btn-toggle-manual';
      DOM.btnToggleHeater.textContent = heater ? 'Pemanas ON (Auto)' : 'Pemanas OFF (Auto)';
      DOM.heaterLockHint.textContent = 'Terkunci di Mode AUTO';
      DOM.heaterLockHint.className = 'manual-lock-hint';
    }
  }

  // 2. Cooling Fan Card & Toggle Button
  if (fan) {
    DOM.cardFan.classList.add('active-fan');
    DOM.fanIconSvg.classList.add('spinning');
    DOM.fanStatusText.textContent = 'COOLING / ON';
    DOM.fanBadge.textContent = 'ON';
    DOM.fanBadge.className = 'actuator-state-badge badge-on';
  } else {
    DOM.cardFan.classList.remove('active-fan');
    DOM.fanIconSvg.classList.remove('spinning');
    DOM.fanStatusText.textContent = 'STANDBY / OFF';
    DOM.fanBadge.textContent = 'OFF';
    DOM.fanBadge.className = 'actuator-state-badge badge-off';
  }

  if (DOM.btnToggleFan && DOM.fanLockHint) {
    if (isManual) {
      DOM.btnToggleFan.disabled = false;
      DOM.btnToggleFan.title = fan ? 'Klik untuk mematikan kipas' : 'Klik untuk menyalakan kipas';
      DOM.btnToggleFan.className = fan ? 'btn-toggle-manual btn-turn-off' : 'btn-toggle-manual btn-turn-on';
      DOM.btnToggleFan.textContent = fan ? 'Matikan Kipas' : 'Nyalakan Kipas';
      DOM.fanLockHint.textContent = 'Kontrol Manual Aktif';
      DOM.fanLockHint.className = 'manual-lock-hint unlocked';
    } else {
      DOM.btnToggleFan.disabled = true;
      DOM.btnToggleFan.title = 'Terkunci di Mode AUTO';
      DOM.btnToggleFan.className = 'btn-toggle-manual';
      DOM.btnToggleFan.textContent = fan ? 'Kipas ON (Auto)' : 'Kipas OFF (Auto)';
      DOM.fanLockHint.textContent = 'Terkunci di Mode AUTO';
      DOM.fanLockHint.className = 'manual-lock-hint';
    }
  }

  // 3. Servo 3-Posisi
  DOM.servoAngleText.textContent = `${servoPosition} ${servoAngle}°`;

  if (DOM.servoPosLeft && DOM.servoPosCenter && DOM.servoPosRight) {
    DOM.servoPosLeft.classList.toggle('active', servoPosition === 'KIRI' || servoAngle === 45);
    DOM.servoPosCenter.classList.toggle('active', servoPosition === 'TENGAH' || servoAngle === 90);
    DOM.servoPosRight.classList.toggle('active', servoPosition === 'KANAN' || servoAngle === 135);
  }

  // 4. Buzzer Alarm & Countdown Mute 30 Detik
  const isAlarmTriggered = buzzer || doorOpen || systemState === 'CRITICAL' || systemState === 'SENSOR_ERROR';
  if (isAlarmTriggered || alarmMuted) {
    DOM.cardBuzzer.classList.add('active-alarm');
    if (alarmMuted) {
      const sisaStr = muteRemaining > 0 ? `DI-MUTE (${muteRemaining}s tersisa)` : 'DI-MUTE (30s)';
      DOM.buzzerStatusText.textContent = sisaStr;
      DOM.buzzerStatusText.style.color = '#F59E0B';
      if (DOM.btnMuteAlarmText) DOM.btnMuteAlarmText.textContent = muteRemaining > 0 ? `Mute (${muteRemaining}s)` : 'Mute Aktif';
    } else if (buzzer) {
      DOM.buzzerStatusText.textContent = doorOpen ? 'BUNYI! (PINTU TERBUKA)' : 'BUNYI! (ALARM BAHAYA)';
      DOM.buzzerStatusText.style.color = '#EF4444';
      if (DOM.btnMuteAlarmText) DOM.btnMuteAlarmText.textContent = 'Mute Alarm (30s)';
    } else {
      DOM.buzzerStatusText.textContent = 'SENYAP (AMAN)';
      DOM.buzzerStatusText.style.color = '#FFFFFF';
      if (DOM.btnMuteAlarmText) DOM.btnMuteAlarmText.textContent = 'Mute Alarm (30s)';
    }
  } else {
    DOM.cardBuzzer.classList.remove('active-alarm');
    DOM.buzzerStatusText.textContent = 'SENYAP (AMAN)';
    DOM.buzzerStatusText.style.color = '#FFFFFF';
    if (DOM.btnMuteAlarmText) DOM.btnMuteAlarmText.textContent = 'Mute Alarm (30s)';
  }
}

// ================= MODE UI =================
function updateModeUI(mode) {
  DOM.modeText.textContent = mode;
  if (mode === 'AUTO') {
    DOM.btnModeAuto.classList.add('active');
    DOM.btnModeManual.classList.remove('active');
  } else {
    DOM.btnModeAuto.classList.remove('active');
    DOM.btnModeManual.classList.add('active');
  }
}

// ================= CRITICAL ALERT & HATCH BANNERS =================
function updateAlertBanner(temp, doorOpen, sensorError, systemState) {
  const isCriticalTemp = !sensorError && (temp <= 35.0 || temp >= 40.0);
  const isAbnormal = doorOpen || sensorError || isCriticalTemp || systemState === 'CRITICAL';

  if (!isAbnormal) {
    DOM.banner.classList.add('hidden');
    return;
  }

  DOM.banner.classList.remove('hidden');

  let reasons = [];
  if (doorOpen) {
    reasons.push('PINTU INKUBATOR TERBUKA! Udara luar masuk.');
  }
  if (sensorError) {
    reasons.push('Sensor DHT22 gagal membaca data suhu/kelembapan!');
  }
  if (isCriticalTemp) {
    if (temp <= 35.0) {
      reasons.push(`Suhu kritis terlalu dingin (${temp.toFixed(1)}°C <= 35.0°C)!`);
    } else if (temp >= 40.0) {
      reasons.push(`Suhu kritis terlalu panas (${temp.toFixed(1)}°C >= 40.0°C)!`);
    }
  }

  DOM.alertTitle.textContent = doorOpen ? 'PERINGATAN KEAMANAN: PINTU INKUBATOR TERBUKA!' : `PERINGATAN KRITIS: Inkubator Berstatus ${systemState}`;
  DOM.alertMessage.textContent = reasons.join(' | ') || 'Kondisi parameter inkubator di luar ambang batas aman.';
}

function updateHatchBanner(chickHatched) {
  if (!DOM.hatchBanner) return;
  if (chickHatched) {
    DOM.hatchBanner.classList.remove('hidden');
  } else {
    DOM.hatchBanner.classList.add('hidden');
  }
}

// ================= ACTIVITY LOG SYSTEM =================
function addActivityLog(category, status, message) {
  if (DOM.emptyLogRow) {
    DOM.emptyLogRow.remove();
    DOM.emptyLogRow = null;
  }

  const now = new Date();
  const timeStr = now.toTimeString().split(' ')[0] + '.' + String(now.getMilliseconds()).padStart(3, '0');

  const row = document.createElement('tr');

  let badgeClass = 'log-badge-mode';
  if (category === 'SERVO') badgeClass = 'log-badge-servo';
  else if (category === 'HEATER') badgeClass = 'log-badge-heater';
  else if (category === 'FAN') badgeClass = 'log-badge-fan';
  else if (category === 'ALARM') badgeClass = 'log-badge-alarm';
  else if (category === 'MQTT') badgeClass = 'log-badge-mqtt';
  else if (category === 'DOOR') badgeClass = 'log-badge-door';
  else if (category === 'HATCH') badgeClass = 'log-badge-hatch';

  row.innerHTML = `
    <td class="time-cell font-mono">${timeStr}</td>
    <td><span class="log-badge ${badgeClass}">${category}</span></td>
    <td><strong class="font-mono">${status}</strong></td>
    <td>${message}</td>
  `;

  DOM.logTableBody.insertBefore(row, DOM.logTableBody.firstChild);

  logCount++;
  DOM.logCounter.textContent = `${logCount} events`;

  if (DOM.logTableBody.children.length > 100) {
    DOM.logTableBody.removeChild(DOM.logTableBody.lastChild);
  }
}

function clearActivityLogs() {
  DOM.logTableBody.innerHTML = `
    <tr class="empty-row" id="emptyLogRow">
      <td colspan="4" class="text-muted text-center">Log aktivitas telah dibersihkan.</td>
    </tr>
  `;
  DOM.emptyLogRow = document.getElementById('emptyLogRow');
  logCount = 0;
  DOM.logCounter.textContent = '0 events';
}

// ================= MQTT COMMAND PUBLISHERS =================
function sendCommand(cmdObj) {
  if (!mqttClient || !mqttClient.connected) {
    alert('Tidak dapat mengirim perintah: Koneksi MQTT sedang terputus!');
    return;
  }
  const payloadStr = JSON.stringify(cmdObj);
  console.log('[MQTT TX Command]', payloadStr);
  mqttClient.publish(MQTT_CONFIG.topics.command, payloadStr, { qos: 1 });
}

function sendTurnServo() {
  sendCommand({ cmd: 'TURN_SERVO' });
  addActivityLog('SERVO', 'COMMAND', 'Perintah manual "TURN_SERVO" dikirim ke ESP32');
}

function sendMuteAlarm() {
  sendCommand({ cmd: 'MUTE_ALARM' });
  addActivityLog('ALARM', 'MUTE 30s', 'Perintah mute alarm 30 detik dikirim ke ESP32');
}

function sendSetMode(mode) {
  if (mode !== 'AUTO' && mode !== 'MANUAL') return;
  sendCommand({ cmd: 'SET_MODE', value: mode });
  addActivityLog('MODE', 'SET_MODE', `Perintah ganti mode ke ${mode} dikirim ke ESP32`);
}

function toggleManualHeater() {
  if (lastState.mode !== 'MANUAL') {
    alert('Kontrol manual lampu hanya dapat digunakan pada mode MANUAL! Ubah mode terlebih dahulu.');
    return;
  }
  const targetState = !lastState.heater;
  sendCommand({ cmd: 'SET_HEATER', value: targetState });
  addActivityLog('HEATER', targetState ? 'SET ON' : 'SET OFF', `Perintah manual pemanas ${targetState ? 'ON' : 'OFF'} dikirim`);
}

function toggleManualFan() {
  if (lastState.mode !== 'MANUAL') {
    alert('Kontrol manual kipas hanya dapat digunakan pada mode MANUAL! Ubah mode terlebih dahulu.');
    return;
  }
  const targetState = !lastState.fan;
  sendCommand({ cmd: 'SET_FAN', value: targetState });
  addActivityLog('FAN', targetState ? 'SET ON' : 'SET OFF', `Perintah manual kipas ${targetState ? 'ON' : 'OFF'} dikirim`);
}

function toggleHatchMonitor() {
  const targetState = !lastState.hatchMonitorEnabled;
  sendCommand({ cmd: 'SET_HATCH_MONITOR', value: targetState });
  addActivityLog('HATCH', targetState ? 'ENABLE' : 'DISABLE', `Perintah monitoring penetasan PIR: ${targetState ? 'AKTIF (Hari 18-21)' : 'NONAKTIF (Hari 1-17)'} dikirim`);
}

function sendResetHatch() {
  sendCommand({ cmd: 'RESET_HATCH' });
  addActivityLog('HATCH', 'RESET', 'Perintah "RESET_HATCH" dikirim ke ESP32');
}

// Expose functions globally for HTML onclick handlers
window.sendTurnServo = sendTurnServo;
window.sendMuteAlarm = sendMuteAlarm;
window.sendSetMode = sendSetMode;
window.toggleManualHeater = toggleManualHeater;
window.toggleManualFan = toggleManualFan;
window.toggleHatchMonitor = toggleHatchMonitor;
window.sendResetHatch = sendResetHatch;
window.clearActivityLogs = clearActivityLogs;
