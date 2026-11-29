/**
 * EGG-GUARD IoT - SMART EGG INCUBATOR DASHBOARD v2.1
 * Protocols: MQTT over WebSockets (wss://broker.emqx.io:8084/mqtt)
 * Hardware: ESP32 DevKit v4 (UTS Pinout: DHT22 GPIO 4, LDR GPIO 34, Relay Pemanas GPIO 18, Relay Kipas GPIO 27, Servo GPIO 13, PIR GPIO 14, Buzzer GPIO 17)
 * Features:
 *  - Manual/Auto Lamp & Fan Control
 *  - 30-Second Timed Mute Alarm Countdown
 *  - Hatching Monitor PIR Toggle (Day 1-17 Inactive vs Day 18-21 Active)
 *  - Real-Time Dual Line Chart with Shaded Hysteresis Zone (37.0°C - 38.5°C)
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
  initTheme();
  initCycleStrip();
  initChart();
  initMQTT();

  if (DOM.bannerMuteBtn) {
    DOM.bannerMuteBtn.addEventListener('click', sendMuteAlarm);
  }
});

// ================= CHART SETUP (Chart.js) =================
function getThemeColors() {
  const styles = getComputedStyle(document.documentElement);
  return {
    heat: styles.getPropertyValue('--heat').trim() || '#E8873A',
    cool: styles.getPropertyValue('--cool').trim() || '#6FB8C9',
    ok: styles.getPropertyValue('--ok').trim() || '#8DB36B',
    line: styles.getPropertyValue('--line').trim() || '#3A322A',
    text: styles.getPropertyValue('--text').trim() || '#EDE6DA',
    text2: styles.getPropertyValue('--text-2').trim() || '#A89E8F',
    surface: styles.getPropertyValue('--surface').trim() || '#1F1A15',
    bg: styles.getPropertyValue('--bg').trim() || '#16120E',
    okBg: styles.getPropertyValue('--ok-bg').trim() || 'rgba(141, 179, 107, 0.14)'
  };
}

function initChart() {
  const chartCanvas = document.getElementById('telemetryChart');
  if (!chartCanvas) return;
  const ctx = chartCanvas.getContext('2d');
  const tc = getThemeColors();

  // Custom Plugin untuk Menggambar Zona Shaded Hysteresis (37.0°C - 38.5°C) & Garis Ambang Batas
  const hysteresisZonePlugin = {
    id: 'hysteresisZonePlugin',
    beforeDraw: (chart) => {
      const yAxis = chart.scales['yTemp'];
      if (!yAxis) return;

      const ctx = chart.ctx;
      const chartArea = chart.chartArea;
      const colors = getThemeColors();

      const yTop = yAxis.getPixelForValue(38.5);
      const yBottom = yAxis.getPixelForValue(37.0);

      if (yTop !== undefined && yBottom !== undefined) {
        ctx.save();
        // Shaded Hysteresis Area
        ctx.fillStyle = colors.okBg;
        ctx.fillRect(chartArea.left, yTop, chartArea.right - chartArea.left, yBottom - yTop);

        // Border Atas 38.5°C (Kipas ON)
        ctx.beginPath();
        ctx.setLineDash([4, 4]);
        ctx.strokeStyle = colors.cool;
        ctx.lineWidth = 1;
        ctx.moveTo(chartArea.left, yTop);
        ctx.lineTo(chartArea.right, yTop);
        ctx.stroke();

        // Border Bawah 37.0°C (Pemanas ON)
        ctx.beginPath();
        ctx.setLineDash([4, 4]);
        ctx.strokeStyle = colors.heat;
        ctx.lineWidth = 1;
        ctx.moveTo(chartArea.left, yBottom);
        ctx.lineTo(chartArea.right, yBottom);
        ctx.stroke();

        // Label teks di sisi kanan
        ctx.font = '10px "IBM Plex Mono", "JetBrains Mono", monospace';
        ctx.textAlign = 'right';

        ctx.fillStyle = colors.cool;
        ctx.fillText('38.5°C Kipas Aktif', chartArea.right - 6, yTop - 4);

        ctx.fillStyle = colors.heat;
        ctx.fillText('37.0°C Pemanas Aktif', chartArea.right - 6, yBottom + 12);

        ctx.restore();
      }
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
          borderColor: tc.heat,
          backgroundColor: 'transparent',
          borderWidth: 2,
          pointRadius: 2.5,
          pointHoverRadius: 5,
          pointBackgroundColor: tc.heat,
          tension: 0.25,
          yAxisID: 'yTemp'
        },
        {
          label: 'Kelembapan (%)',
          data: [],
          borderColor: tc.cool,
          backgroundColor: 'transparent',
          borderWidth: 1.8,
          pointRadius: 2.5,
          pointHoverRadius: 5,
          pointBackgroundColor: tc.cool,
          tension: 0.25,
          yAxisID: 'yHum'
        }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: { duration: 150 },
      interaction: {
        mode: 'index',
        intersect: false
      },
      plugins: {
        legend: { display: false },
        tooltip: {
          backgroundColor: tc.surface,
          titleColor: tc.text,
          bodyColor: tc.text2,
          borderColor: tc.line,
          borderWidth: 1,
          padding: 8,
          displayColors: true,
          bodyFont: { family: "'IBM Plex Mono', 'JetBrains Mono', monospace", size: 11 }
        }
      },
      scales: {
        x: {
          grid: { color: tc.line },
          ticks: {
            color: tc.text2,
            font: { family: "'IBM Plex Mono', 'JetBrains Mono', monospace", size: 10 }
          }
        },
        yTemp: {
          type: 'linear',
          position: 'left',
          min: 32,
          max: 42,
          grid: { color: tc.line },
          ticks: {
            color: tc.heat,
            font: { family: "'IBM Plex Mono', 'JetBrains Mono', monospace", size: 10 },
            callback: (val) => val.toFixed(1) + '°C'
          },
          title: {
            display: true,
            text: 'Suhu (°C)',
            color: tc.heat,
            font: { weight: 'bold', size: 10, family: "'IBM Plex Mono', 'JetBrains Mono', monospace" }
          }
        },
        yHum: {
          type: 'linear',
          position: 'right',
          min: 30,
          max: 85,
          grid: { drawOnChartArea: false },
          ticks: {
            color: tc.cool,
            font: { family: "'IBM Plex Mono', 'JetBrains Mono', monospace", size: 10 },
            callback: (val) => val.toFixed(0) + '%'
          },
          title: {
            display: true,
            text: 'Kelembapan (%)',
            color: tc.cool,
            font: { weight: 'bold', size: 10, family: "'IBM Plex Mono', 'JetBrains Mono', monospace" }
          }
        }
      }
    },
    plugins: [hysteresisZonePlugin]
  });
}

function updateChartTheme() {
  if (!telemetryChart) return;
  const tc = getThemeColors();
  const dsTemp = telemetryChart.data.datasets[0];
  const dsHum = telemetryChart.data.datasets[1];
  dsTemp.borderColor = tc.heat;
  dsTemp.pointBackgroundColor = tc.heat;
  dsHum.borderColor = tc.cool;
  dsHum.pointBackgroundColor = tc.cool;

  const opts = telemetryChart.options;
  opts.plugins.tooltip.backgroundColor = tc.surface;
  opts.plugins.tooltip.titleColor = tc.text;
  opts.plugins.tooltip.bodyColor = tc.text2;
  opts.plugins.tooltip.borderColor = tc.line;

  opts.scales.x.grid.color = tc.line;
  opts.scales.x.ticks.color = tc.text2;
  opts.scales.yTemp.grid.color = tc.line;
  opts.scales.yTemp.ticks.color = tc.heat;
  opts.scales.yTemp.title.color = tc.heat;
  opts.scales.yHum.ticks.color = tc.cool;
  opts.scales.yHum.title.color = tc.cool;

  telemetryChart.update('none');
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
  console.log('[MQTT] Menghubungkan ke:', url);

  DOM.brokerStatusText.textContent = 'Menghubungkan...';
  DOM.brokerDot.className = 'status-dot dot-amber';

  try {
    mqttClient = mqtt.connect(url, {
      clientId: MQTT_CONFIG.clientId,
      clean: true,
      connectTimeout: 8000,
      reconnectPeriod: 3000
    });

    mqttClient.on('connect', () => {
      console.log('[MQTT] Terhubung ke Broker EMQX');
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
      markDeviceOffline();
    });

    mqttClient.on('reconnect', () => {
      DOM.brokerStatusText.textContent = 'Menyambung Ulang...';
      DOM.brokerDot.className = 'status-dot dot-amber';
    });

  } catch (err) {
    console.error('[MQTT Init Gagal]', err);
    DOM.brokerStatusText.textContent = 'Inisialisasi Gagal';
    DOM.brokerDot.className = 'status-dot dot-red';
  }
}

// ================= STATUS (LWT) HANDLER =================
function markDeviceOffline() {
  document.body.classList.add('esp32-offline');
  DOM.deviceStatusText.textContent = 'ESP32 OFFLINE';
  DOM.deviceDot.className = 'status-dot dot-red';
  const staleBadge = document.getElementById('tempStaleBadge');
  if (staleBadge) {
    const lastTime = (DOM.lastSeenTime && DOM.lastSeenTime.textContent) ? DOM.lastSeenTime.textContent : '--:--:--';
    staleBadge.textContent = `data terakhir ${lastTime}`;
  }
  const statusSentence = document.getElementById('statusSentence');
  if (statusSentence) {
    const lastTime = (DOM.lastSeenTime && DOM.lastSeenTime.textContent) ? DOM.lastSeenTime.textContent : '--:--:--';
    statusSentence.textContent = `ESP32 offline. Menampilkan data terakhir ${lastTime}.`;
    statusSentence.className = 'status-sentence is-muted';
  }
  if (lastState.deviceOnline !== false) {
    addActivityLog('MQTT', 'OFFLINE', 'ESP32 terputus dari jaringan (LWT: OFFLINE)');
    lastState.deviceOnline = false;
  }
}

function handleStatusMessage(statusStr) {
  const status = statusStr.trim().toUpperCase();
  console.log('[MQTT LWT Status]', status);

  if (status === 'ONLINE') {
    document.body.classList.remove('esp32-offline');
    DOM.deviceStatusText.textContent = 'ESP32 ONLINE';
    DOM.deviceDot.className = 'status-dot dot-green';
    if (lastState.deviceOnline !== true) {
      addActivityLog('MQTT', 'ONLINE', 'ESP32 terhubung dan siap beroperasi (LWT: ONLINE)');
      lastState.deviceOnline = true;
    }
  } else {
    markDeviceOffline();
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
    document.body.classList.remove('esp32-offline');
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
  updateCycleSuggestion(hatchMonitorEnabled);

  // 6. UPDATE CHART
  if (!isNaN(temp) && !isNaN(hum)) {
    updateChart(timeLabel, temp, hum);
  }

  // 7. UPDATE PANEL AKTUATOR (Relay, Fan, Servo, Buzzer Countdown, Manual Toggles)
  updateActuatorsUI(heaterRelay, coolingFan, servoAngle, servoPosition, buzzerAlarm, systemState, doorOpen, alarmMuted, muteRemaining, mode);

  // 8. DYNAMIC CRITICAL ALERT, HATCH BANNERS, STATUS SENTENCE & TWIN SVG
  updateAlertBanner(temp, doorOpen, sensorError, systemState);
  updateHatchBanner(chickHatched);
  updateStatusSentence(temp, hum, doorOpen, sensorError, chickHatched);
  renderTwinSVG({
    temp,
    hum,
    heaterRelay,
    coolingFan,
    servoAngle,
    servoPosition,
    doorOpen,
    pirMotion,
    hatchMonitorEnabled,
    chickHatched,
    sensorError
  });

  // 9. LOG PERUBAHAN EVENT PENTING
  if (lastState.heater !== null && lastState.heater !== heaterRelay) {
    addActivityLog('HEATER', heaterRelay ? 'ON' : 'OFF',
      heaterRelay ? `Lampu pemanas menyala (${mode === 'MANUAL' ? 'Kontrol Manual' : 'Suhu < 37.0°C'})` : `Lampu pemanas mati (${mode === 'MANUAL' ? 'Kontrol Manual' : 'Suhu >= 37.5°C'})`);
  }
  lastState.heater = heaterRelay;

  if (lastState.fan !== null && lastState.fan !== coolingFan) {
    addActivityLog('FAN', coolingFan ? 'ON' : 'OFF',
      coolingFan ? `Kipas pendingin aktif (${mode === 'MANUAL' ? 'Kontrol Manual' : 'Suhu > 38.5°C'})` : `Kipas pendingin mati (${mode === 'MANUAL' ? 'Kontrol Manual' : 'Suhu <= 38.0°C'})`);
  }
  lastState.fan = coolingFan;

  if (lastState.servoPosition !== null && (lastState.servoPosition !== servoPosition || lastState.servoAngle !== servoAngle)) {
    addActivityLog('SERVO', `${servoPosition} (${servoAngle}°)`, `Rak telur berganti ke posisi ${servoPosition} sudut ${servoAngle}°`);
  }
  lastState.servoAngle = servoAngle;
  lastState.servoPosition = servoPosition;

  if (lastState.doorOpen !== null && lastState.doorOpen !== doorOpen) {
    if (doorOpen) {
      addActivityLog('DOOR', 'TERBUKA', `Pintu terbuka (LDR: ${ldr}). Alarm siaga aktif.`);
    } else {
      addActivityLog('DOOR', 'TERTUTUP', `Pintu tertutup rapat kembali (LDR: ${ldr}). Ruang inkubator aman.`);
    }
  }
  lastState.doorOpen = doorOpen;

  if (lastState.hatchMonitorEnabled !== null && lastState.hatchMonitorEnabled !== hatchMonitorEnabled) {
    addActivityLog('HATCH', hatchMonitorEnabled ? 'MONITOR ON' : 'MONITOR OFF',
      hatchMonitorEnabled ? 'Monitoring penetasan PIR diaktifkan (Fase Akhir Hari 18-21)' : 'Monitoring penetasan PIR dinonaktifkan (Hari 1-17)');
  }
  lastState.hatchMonitorEnabled = hatchMonitorEnabled;

  if (lastState.chickHatched !== null && lastState.chickHatched !== chickHatched) {
    if (chickHatched) {
      addActivityLog('HATCH', 'MENETAS', 'Sensor PIR HC-SR501 mendeteksi gerakan terkonfirmasi di dalam inkubator.');
    } else {
      addActivityLog('HATCH', 'RESET', 'Status deteksi penetasan telah di-reset ke kondisi awal.');
    }
  }
  lastState.chickHatched = chickHatched;

  if (lastState.alarmMuted !== null && lastState.alarmMuted !== alarmMuted) {
    if (alarmMuted) {
      addActivityLog('ALARM', 'DIBISUKAN', 'Alarm dibisukan sementara selama 30 detik');
    } else {
      addActivityLog('ALARM', 'SIAGA', 'Durasi bisu 30 detik berakhir, alarm siaga kembali');
    }
  }
  lastState.alarmMuted = alarmMuted;
  lastState.muteRemaining = muteRemaining;

  if (lastState.systemState !== null && lastState.systemState !== systemState) {
    addActivityLog('SYSTEM', systemState, `Status sistem inkubator: ${systemState} (T: ${temp}°C, H: ${hum}%)`);
  }
  lastState.systemState = systemState;
}

// ================= KPI UPDATERS =================
function updateTempKPI(temp, systemState, isError) {
  if (isError || isNaN(temp)) {
    DOM.tempValue.textContent = 'ERR';
    DOM.tempBadge.textContent = 'ERROR';
    DOM.tempBadge.className = 'kpi-badge badge-danger';
    DOM.tempDiagnostic.textContent = 'Sensor DHT22 gagal membaca data';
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
    DOM.tempDiagnostic.textContent = temp <= 35.0 ? 'Suhu kritis terlalu dingin (<=35.0°C)' : 'Suhu kritis terlalu panas (>=40.0°C)';
  } else if (temp < 37.0) {
    DOM.tempBadge.textContent = 'PEMANASAN';
    DOM.tempBadge.className = 'kpi-badge badge-heating';
    DOM.tempMeterFill.className = 'meter-fill fill-amber';
    DOM.tempDiagnostic.textContent = 'Suhu di bawah 37.0°C, pemanas aktif';
  } else if (temp >= 37.0 && temp < 37.5) {
    DOM.tempBadge.textContent = 'PEMANASAN';
    DOM.tempBadge.className = 'kpi-badge badge-heating';
    DOM.tempMeterFill.className = 'meter-fill fill-amber';
    DOM.tempDiagnostic.textContent = 'Pemanasan aktif menuju target 37.5°C';
  } else if (temp > 38.5) {
    DOM.tempBadge.textContent = 'PENDINGINAN';
    DOM.tempBadge.className = 'kpi-badge badge-cooling';
    DOM.tempMeterFill.className = 'meter-fill fill-cyan';
    DOM.tempDiagnostic.textContent = 'Suhu melebihi 38.5°C, pendinginan aktif';
  } else {
    DOM.tempBadge.textContent = 'OPTIMAL';
    DOM.tempBadge.className = 'kpi-badge badge-optimal';
    DOM.tempMeterFill.className = 'meter-fill';
    DOM.tempDiagnostic.textContent = 'Suhu stabil dalam ambang batas ideal (37.0°C – 38.5°C)';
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
    DOM.humDiagnostic.textContent = 'Kelembapan di bawah batas ideal 50%';
  } else if (hum > 60.0) {
    DOM.humBadge.textContent = 'TINGGI';
    DOM.humBadge.className = 'kpi-badge badge-cooling';
    DOM.humDiagnostic.textContent = 'Kelembapan di atas batas ideal 60%';
  } else {
    DOM.humBadge.textContent = 'OPTIMAL';
    DOM.humBadge.className = 'kpi-badge badge-optimal';
    DOM.humDiagnostic.textContent = 'Kelembapan ideal untuk cangkang (50% – 60%)';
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
    DOM.doorBadge.textContent = 'TERBUKA';
    DOM.doorBadge.className = 'kpi-badge badge-danger';
    DOM.doorIcon.textContent = 'BUKA';
    DOM.doorStatusText.textContent = 'PINTU TERBUKA (PERIKSA)';
    DOM.doorStatusText.className = 'status-text-large font-mono is-danger';
    DOM.doorDiagnostic.textContent = (ldr === 0 || ldr === 1)
      ? 'Sinyal DO: LOW (0) Cahaya Luar Masuk'
      : `Panas bocor keluar, nilai ADC: ${ldr}`;
  } else {
    DOM.kpiDoorCard.classList.remove('door-open');
    DOM.doorBadge.textContent = 'TERTUTUP';
    DOM.doorBadge.className = 'kpi-badge badge-optimal';
    DOM.doorIcon.textContent = 'TUTUP';
    DOM.doorStatusText.textContent = 'PINTU TERTUTUP (AMAN)';
    DOM.doorStatusText.className = 'status-text-large font-mono is-ok';
    DOM.doorDiagnostic.textContent = (ldr === 0 || ldr === 1)
      ? 'Sinyal DO: HIGH (1) Ruang Inkubator Rapat'
      : `Ruang tertutup rapat, nilai ADC: ${ldr}`;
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
    DOM.hatchIcon.textContent = 'SIAP';
    DOM.hatchStatusText.textContent = 'NONAKTIF (HARI 1-17)';
    DOM.hatchStatusText.className = 'status-text-large font-mono is-muted';
    DOM.hatchDiagnostic.textContent = 'PIR dinonaktifkan pada masa pengeraman biasa';
    if (DOM.hatchActionWrap) DOM.hatchActionWrap.style.display = 'none';
  } else {
    // Mode Aktif (Hari 18-21 atau pengujian)
    if (chickHatched) {
      DOM.kpiHatchCard.classList.add('chick-hatched');
      DOM.hatchBadge.textContent = 'MENETAS';
      DOM.hatchBadge.className = 'kpi-badge badge-hatched';
      DOM.hatchIcon.textContent = 'PIR AKTIF';
      DOM.hatchStatusText.textContent = 'TERDETEKSI MENETAS';
      DOM.hatchStatusText.className = 'status-text-large font-mono is-hatch';
      DOM.hatchDiagnostic.textContent = 'Gerakan terkonfirmasi berkelanjutan > 4 detik';
      if (DOM.hatchActionWrap) DOM.hatchActionWrap.style.display = 'block';
    } else {
      DOM.kpiHatchCard.classList.remove('chick-hatched');
      DOM.hatchBadge.textContent = pirMotion ? 'GERAKAN' : 'AKTIF';
      DOM.hatchBadge.className = pirMotion ? 'kpi-badge badge-heating' : 'kpi-badge badge-optimal';
      DOM.hatchIcon.textContent = 'PANTAU';
      DOM.hatchStatusText.textContent = 'MONITORING (HARI 18-21)';
      DOM.hatchStatusText.className = 'status-text-large font-mono is-ok';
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
    DOM.fanStatusText.textContent = 'COOLING / ON';
    DOM.fanBadge.textContent = 'ON';
    DOM.fanBadge.className = 'actuator-state-badge badge-on';
  } else {
    DOM.cardFan.classList.remove('active-fan');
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
      const sisaStr = muteRemaining > 0 ? `Alarm dibisukan, ${muteRemaining} dtk lagi` : 'Alarm dibisukan, 30 dtk';
      DOM.buzzerStatusText.textContent = sisaStr;
      DOM.buzzerStatusText.className = 'actuator-status-text font-mono is-heat';
      if (DOM.btnMuteAlarmText) DOM.btnMuteAlarmText.textContent = muteRemaining > 0 ? `Bisu (${muteRemaining}s)` : 'Bisu Aktif';
    } else if (buzzer) {
      DOM.buzzerStatusText.textContent = doorOpen ? 'BUNYI (PINTU TERBUKA)' : 'BUNYI (ALARM BAHAYA)';
      DOM.buzzerStatusText.className = 'actuator-status-text font-mono is-danger';
      if (DOM.btnMuteAlarmText) DOM.btnMuteAlarmText.textContent = 'Bisukan Alarm (30s)';
    } else {
      DOM.buzzerStatusText.textContent = 'SENYAP (AMAN)';
      DOM.buzzerStatusText.className = 'actuator-status-text font-mono is-normal';
      if (DOM.btnMuteAlarmText) DOM.btnMuteAlarmText.textContent = 'Bisukan Alarm (30s)';
    }
  } else {
    DOM.cardBuzzer.classList.remove('active-alarm');
    DOM.buzzerStatusText.textContent = 'SENYAP (AMAN)';
    DOM.buzzerStatusText.className = 'actuator-status-text font-mono is-normal';
    if (DOM.btnMuteAlarmText) DOM.btnMuteAlarmText.textContent = 'Bisukan Alarm (30s)';
  }
}

// ================= MODE UI =================
function updateModeUI(mode) {
  DOM.modeText.textContent = mode;
  const manualReminder = document.getElementById('manualReminderSlot');
  if (mode === 'AUTO') {
    DOM.btnModeAuto.classList.add('active');
    DOM.btnModeManual.classList.remove('active');
    if (manualReminder) manualReminder.classList.add('hidden');
  } else {
    DOM.btnModeAuto.classList.remove('active');
    DOM.btnModeManual.classList.add('active');
    if (manualReminder) manualReminder.classList.remove('hidden');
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
    reasons.push('Pintu inkubator terbuka.');
  }
  if (sensorError) {
    reasons.push('Sensor DHT22 gagal membaca data suhu/kelembapan.');
  }
  if (isCriticalTemp) {
    if (temp <= 35.0) {
      reasons.push(`Suhu kritis terlalu dingin (${temp.toFixed(1)}°C <= 35.0°C).`);
    } else if (temp >= 40.0) {
      reasons.push(`Suhu kritis terlalu panas (${temp.toFixed(1)}°C >= 40.0°C).`);
    }
  }

  DOM.alertTitle.textContent = doorOpen ? 'STATUS KRITIS: Pintu inkubator terbuka' : `STATUS KRITIS: Sistem berstatus ${systemState}`;
  DOM.alertMessage.textContent = reasons.join(' ') || 'Parameter inkubator di luar ambang batas aman.';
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
      <td colspan="4" class="text-muted text-center font-mono">Log aktivitas telah dibersihkan.</td>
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

// ================= DIGITAL TWIN SVG RENDERER =================
function renderTwinSVG(state) {
  const bulb = document.getElementById('twinHeaterBulb');
  const heaterLabel = document.getElementById('twinHeaterLabel');
  const fanBlades = document.getElementById('twinFanBlades');
  const fanLabel = document.getElementById('twinFanLabel');
  const tray = document.getElementById('twinEggTray');
  const servoLabel = document.getElementById('twinServoLabel');
  const doorEdge = document.getElementById('twinDoorEdge');
  const annotLdr = document.getElementById('twinAnnotLdr');
  const annotDht = document.getElementById('twinAnnotDht');
  const pirDot = document.getElementById('twinPirDot');
  const annotPir = document.getElementById('twinAnnotPir');

  if (bulb) {
    bulb.setAttribute('fill', state.heaterRelay ? 'var(--heat)' : 'none');
    bulb.setAttribute('stroke', state.heaterRelay ? 'var(--heat)' : 'currentColor');
  }
  if (heaterLabel) {
    heaterLabel.textContent = state.heaterRelay ? 'Menyala' : 'Mati';
  }

  if (fanBlades) {
    fanBlades.classList.toggle('twin-fan-spinning', !!state.coolingFan);
    fanBlades.setAttribute('color', state.coolingFan ? 'var(--cool)' : 'currentColor');
  }
  if (fanLabel) {
    fanLabel.textContent = state.coolingFan ? 'Menyala' : 'Mati';
  }

  if (tray) {
    const deg = (state.servoAngle === 45) ? -14 : (state.servoAngle === 135 ? 14 : 0);
    tray.setAttribute('transform', `rotate(${deg})`);
  }
  if (servoLabel) {
    const posText = state.servoPosition === 'KIRI' ? 'Kiri' : (state.servoPosition === 'KANAN' ? 'Kanan' : 'Tengah');
    servoLabel.textContent = `Rak telur: ${posText} ${state.servoAngle}°`;
  }

  if (doorEdge) {
    doorEdge.setAttribute('stroke', state.doorOpen ? 'var(--danger)' : 'var(--ok)');
    doorEdge.setAttribute('x1', state.doorOpen ? '518' : '510');
    doorEdge.setAttribute('x2', state.doorOpen ? '528' : '510');
  }
  if (annotLdr) {
    annotLdr.textContent = state.doorOpen ? 'Terbuka' : 'Tertutup';
  }

  if (annotDht) {
    const tStr = (!state.sensorError && !isNaN(state.temp)) ? state.temp.toFixed(1) : 'ERR';
    const hStr = (!state.sensorError && !isNaN(state.hum)) ? state.hum.toFixed(0) : '--';
    annotDht.textContent = `${tStr}°C · ${hStr}%`;
  }

  if (pirDot) {
    pirDot.classList.toggle('twin-pir-blink', !!state.pirMotion);
    if (state.chickHatched) {
      pirDot.setAttribute('fill', 'var(--hatch)');
    } else if (state.pirMotion) {
      pirDot.setAttribute('fill', 'var(--heat)');
    } else if (state.hatchMonitorEnabled) {
      pirDot.setAttribute('fill', 'var(--ok)');
    } else {
      pirDot.setAttribute('fill', 'var(--text-2)');
    }
  }
  if (annotPir) {
    if (!state.hatchMonitorEnabled) annotPir.textContent = 'Nonaktif';
    else if (state.chickHatched) annotPir.textContent = 'Menetas';
    else if (state.pirMotion) annotPir.textContent = 'Gerakan';
    else annotPir.textContent = 'Siaga';
  }
}

// ================= STATUS SENTENCE =================
function updateStatusSentence(temp, hum, doorOpen, sensorError, chickHatched) {
  const el = document.getElementById('statusSentence');
  if (!el) return;

  if (sensorError || isNaN(temp)) {
    el.textContent = 'Perlu perhatian: sensor DHT22 gagal membaca data suhu.';
    el.className = 'status-sentence is-danger';
    return;
  }
  if (doorOpen) {
    el.textContent = `Perlu perhatian: pintu terbuka. Suhu ${temp.toFixed(1)}°C.`;
    el.className = 'status-sentence is-danger';
    return;
  }
  if (temp <= 35.0 || temp >= 40.0) {
    el.textContent = `Perlu perhatian: suhu kritis ${temp.toFixed(1)}°C, pintu tertutup.`;
    el.className = 'status-sentence is-danger';
    return;
  }
  if (chickHatched) {
    el.textContent = `Deteksi penetasan aktif. Suhu ${temp.toFixed(1)}°C, pintu tertutup.`;
    el.className = 'status-sentence is-hatch';
    return;
  }
  const humText = isNaN(hum) ? '--' : hum.toFixed(0);
  if (temp < 37.0) {
    el.textContent = `Pemanas bekerja. Suhu ${temp.toFixed(1)}°C (di bawah 37.0°C), kelembapan ${humText}%, pintu tertutup.`;
    el.className = 'status-sentence is-heat';
  } else if (temp > 38.5) {
    el.textContent = `Pendingin bekerja. Suhu ${temp.toFixed(1)}°C (di atas 38.5°C), kelembapan ${humText}%, pintu tertutup.`;
    el.className = 'status-sentence is-cool';
  } else {
    el.textContent = `Semua aman. Suhu ${temp.toFixed(1)}°C, kelembapan ${humText}%, pintu tertutup.`;
    el.className = 'status-sentence is-normal';
  }
}

// ================= THEME MANAGER (DARK / LIGHT) =================
function applyTheme(theme) {
  const isLight = (theme === 'light');
  if (isLight) {
    document.documentElement.setAttribute('data-theme', 'light');
  } else {
    document.documentElement.removeAttribute('data-theme');
  }
  const btn = document.getElementById('btnThemeToggle');
  if (btn) {
    btn.textContent = isLight ? 'Tema: Terang' : 'Tema: Gelap';
  }
  updateChartTheme();
}

function initTheme() {
  let saved = null;
  try {
    saved = localStorage.getItem('eggguard_theme');
  } catch (e) {
    saved = null;
  }
  const prefersLight = window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches;
  const initialTheme = saved || (prefersLight ? 'light' : 'dark');
  applyTheme(initialTheme);

  const btn = document.getElementById('btnThemeToggle');
  if (btn) {
    btn.addEventListener('click', () => {
      const current = document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
      const next = current === 'light' ? 'dark' : 'light';
      applyTheme(next);
      try {
        localStorage.setItem('eggguard_theme', next);
      } catch (e) {
        // Abaikan jika localStorage tidak tersedia
      }
    });
  }
}

// ================= PITA SIKLUS 21 HARI (PASIF, TANPA COMMAND OTOMATIS) =================
let currentCycleDay = null;

function renderCycleStrip(dateStr) {
  const dayEl = document.getElementById('cycleDayText');
  const phaseEl = document.getElementById('cyclePhaseBadge');
  if (!dayEl || !phaseEl) return;

  if (!dateStr) {
    currentCycleDay = null;
    dayEl.textContent = 'Siklus 21 Hari: tanggal mulai belum diisi';
    phaseEl.textContent = 'Fase Pengeraman (1–17)';
    phaseEl.classList.remove('is-hatch-phase');
    updateCycleSuggestion(lastState.hatchMonitorEnabled);
    return;
  }

  const start = new Date(dateStr + 'T00:00:00');
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const diffDays = Math.floor((today - start) / 86400000) + 1;
  currentCycleDay = Math.max(1, diffDays);

  const clampedDay = Math.min(currentCycleDay, 21);
  dayEl.textContent = currentCycleDay > 21
    ? `Hari ke-${currentCycleDay} (melewati siklus 21 hari)`
    : `Hari ke-${clampedDay} dari 21`;

  if (currentCycleDay >= 18) {
    phaseEl.textContent = 'Fase Penetasan (18–21)';
    phaseEl.classList.add('is-hatch-phase');
  } else {
    phaseEl.textContent = 'Fase Pengeraman (1–17)';
    phaseEl.classList.remove('is-hatch-phase');
  }
  updateCycleSuggestion(lastState.hatchMonitorEnabled);
}

function updateCycleSuggestion(hatchMonitorEnabled) {
  const sugEl = document.getElementById('cycleSuggestion');
  if (!sugEl) return;
  if (currentCycleDay !== null && currentCycleDay >= 18 && !hatchMonitorEnabled) {
    sugEl.classList.remove('hidden');
  } else {
    sugEl.classList.add('hidden');
  }
}

function initCycleStrip() {
  const input = document.getElementById('cycleStartDate');
  if (!input) return;

  let savedDate = '';
  try {
    savedDate = localStorage.getItem('eggguard_cycle_start') || '';
  } catch (e) {
    savedDate = '';
  }

  if (savedDate) input.value = savedDate;
  renderCycleStrip(savedDate);

  input.addEventListener('change', () => {
    const val = input.value;
    try {
      if (val) localStorage.setItem('eggguard_cycle_start', val);
      else localStorage.removeItem('eggguard_cycle_start');
    } catch (e) {
      // Abaikan jika localStorage tidak tersedia
    }
    renderCycleStrip(val);
  });
}
