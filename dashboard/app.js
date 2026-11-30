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
  document.body.classList.add('no-telemetry', 'esp32-offline');
  initTheme();
  initTechMode();
  initDrawerTabs();
  initCycleStrip();
  initChart();
  initMQTT();
  updateConnectionSummary('connecting');

  if (DOM.bannerMuteBtn) {
    DOM.bannerMuteBtn.addEventListener('click', sendMuteAlarm);
  }
});

// ================= CHART SETUP (Chart.js) =================
function getThemeColors() {
  const styles = getComputedStyle(document.documentElement);
  return {
    heat: styles.getPropertyValue('--heat').trim() || '#F59A5B',
    cool: styles.getPropertyValue('--cool').trim() || '#5CC8E0',
    ok: styles.getPropertyValue('--ok').trim() || '#5FC07F',
    line: styles.getPropertyValue('--line').trim() || '#2A3038',
    text: styles.getPropertyValue('--text').trim() || '#E6E9ED',
    text2: styles.getPropertyValue('--text-2').trim() || '#9AA4B1',
    surface: styles.getPropertyValue('--surface').trim() || '#171B21',
    bg: styles.getPropertyValue('--bg').trim() || '#101317',
    okBg: styles.getPropertyValue('--ok-bg').trim() || 'rgba(95, 192, 127, 0.12)'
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
        ctx.font = '11px system-ui, -apple-system, sans-serif';
        ctx.textAlign = 'right';

        ctx.fillStyle = colors.cool;
        ctx.fillText('38.5°C Kipas menyala', chartArea.right - 6, yTop - 4);

        ctx.fillStyle = colors.heat;
        ctx.fillText('37.0°C Pemanas menyala', chartArea.right - 6, yBottom + 12);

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
          borderWidth: 1.5,
          pointRadius: 0,
          pointHoverRadius: 4,
          pointBackgroundColor: tc.heat,
          tension: 0.25,
          yAxisID: 'yTemp'
        },
        {
          label: 'Kelembapan (%)',
          data: [],
          borderColor: tc.cool,
          backgroundColor: 'transparent',
          borderWidth: 1,
          pointRadius: 0,
          pointHoverRadius: 4,
          pointBackgroundColor: tc.cool,
          tension: 0.25,
          yAxisID: 'yHum'
        }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: false,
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
          bodyFont: { family: 'system-ui, -apple-system, sans-serif', size: 11 }
        }
      },
      scales: {
        x: {
          grid: { display: false },
          ticks: {
            color: tc.text2,
            font: { family: 'system-ui, -apple-system, sans-serif', size: 10 }
          }
        },
        yTemp: {
          type: 'linear',
          position: 'left',
          min: 32,
          max: 42,
          grid: { color: tc.line, lineWidth: 0.5 },
          ticks: {
            color: tc.heat,
            font: { family: 'system-ui, -apple-system, sans-serif', size: 10 },
            callback: (val) => val.toFixed(1) + '°C'
          },
          title: {
            display: true,
            text: 'Suhu (°C)',
            color: tc.heat,
            font: { weight: 'bold', size: 10, family: 'system-ui, -apple-system, sans-serif' }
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
            font: { family: 'system-ui, -apple-system, sans-serif', size: 10 },
            callback: (val) => val.toFixed(0) + '%'
          },
          title: {
            display: true,
            text: 'Kelembapan (%)',
            color: tc.cool,
            font: { weight: 'bold', size: 10, family: 'system-ui, -apple-system, sans-serif' }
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

  opts.scales.x.ticks.color = tc.text2;
  opts.scales.yTemp.grid.color = tc.line;
  opts.scales.yTemp.ticks.color = tc.heat;
  opts.scales.yTemp.title.color = tc.heat;
  opts.scales.yHum.ticks.color = tc.cool;
  opts.scales.yHum.title.color = tc.cool;

  telemetryChart.update('none');
  renderSparklines();
}

// ================= SPARKLINE SVG TIPIS =================
function renderSparkline(lineId, dotId, values, width, height, defaultMin, defaultMax) {
  const line = document.getElementById(lineId);
  const dot = document.getElementById(dotId);
  if (!line || !dot) return;

  const clean = (values || []).filter((v) => typeof v === 'number' && !isNaN(v));
  if (clean.length === 0) {
    line.setAttribute('points', '');
    dot.classList.add('hidden');
    return;
  }

  const minVal = Math.min(defaultMin, ...clean);
  const maxVal = Math.max(defaultMax, ...clean);
  const span = maxVal - minVal || 1;
  const pad = 2;
  const usableH = height - pad * 2;

  const pts = clean.map((v, idx) => {
    const x = clean.length === 1 ? width - pad : (idx / (clean.length - 1)) * (width - pad * 2) + pad;
    const y = pad + (1 - (v - minVal) / span) * usableH;
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });

  line.setAttribute('points', pts.join(' '));

  const lastPt = pts[pts.length - 1].split(',');
  dot.setAttribute('cx', lastPt[0]);
  dot.setAttribute('cy', lastPt[1]);
  dot.classList.remove('hidden');

  if (lineId === 'tempSparkLine') {
    const zone = document.getElementById('tempSparkZone');
    if (zone) {
      const yTop = pad + (1 - (38.5 - minVal) / span) * usableH;
      const yBot = pad + (1 - (37.0 - minVal) / span) * usableH;
      zone.setAttribute('y', Math.max(0, yTop).toFixed(1));
      zone.setAttribute('height', Math.max(1, yBot - yTop).toFixed(1));
    }
  }
}

function renderSparklines() {
  if (!telemetryChart) return;
  const tempData = telemetryChart.data.datasets[0].data;
  const humData = telemetryChart.data.datasets[1].data;
  renderSparkline('tempSparkLine', 'tempSparkDot', tempData, 120, 28, 35, 40);
  renderSparkline('humSparkLine', 'humSparkDot', humData, 96, 28, 40, 75);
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
  renderSparklines();
}

// ================= SPARKLINE SVG TIPIS =================
function renderSparkline(lineId, dotId, values, width, height, defaultMin, defaultMax) {
  const line = document.getElementById(lineId);
  const dot = document.getElementById(dotId);
  if (!line || !dot) return;

  const clean = (values || []).filter((v) => typeof v === 'number' && !isNaN(v));
  if (clean.length === 0) {
    line.setAttribute('points', '');
    dot.classList.add('hidden');
    return;
  }

  const minVal = Math.min(defaultMin, ...clean);
  const maxVal = Math.max(defaultMax, ...clean);
  const span = maxVal - minVal || 1;
  const pad = 2;
  const usableH = height - pad * 2;

  const pts = clean.map((v, idx) => {
    const x = clean.length === 1 ? width - pad : (idx / (clean.length - 1)) * (width - pad * 2) + pad;
    const y = pad + (1 - (v - minVal) / span) * usableH;
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });

  line.setAttribute('points', pts.join(' '));

  const lastPt = pts[pts.length - 1].split(',');
  dot.setAttribute('cx', lastPt[0]);
  dot.setAttribute('cy', lastPt[1]);
  dot.classList.remove('hidden');

  if (lineId === 'tempSparkLine') {
    const zone = document.getElementById('tempSparkZone');
    if (zone) {
      const yTop = pad + (1 - (38.5 - minVal) / span) * usableH;
      const yBot = pad + (1 - (37.0 - minVal) / span) * usableH;
      zone.setAttribute('y', Math.max(0, yTop).toFixed(1));
      zone.setAttribute('height', Math.max(1, yBot - yTop).toFixed(1));
    }
  }
}

function renderSparklines() {
  if (!telemetryChart) return;
  const tempData = telemetryChart.data.datasets[0].data;
  const humData = telemetryChart.data.datasets[1].data;
  renderSparkline('tempSparkLine', 'tempSparkDot', tempData, 120, 28, 35, 40);
  renderSparkline('humSparkLine', 'humSparkDot', humData, 96, 28, 40, 75);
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
      updateConnectionSummary(lastState.deviceOnline ? 'online' : 'waiting');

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
      updateConnectionSummary('broker_error');
    });

    mqttClient.on('offline', () => {
      DOM.brokerStatusText.textContent = 'Offline';
      DOM.brokerDot.className = 'status-dot dot-red';
      markDeviceOffline();
      updateConnectionSummary('broker_error');
    });

    mqttClient.on('reconnect', () => {
      DOM.brokerStatusText.textContent = 'Menyambung Ulang...';
      DOM.brokerDot.className = 'status-dot dot-amber';
      updateConnectionSummary('connecting');
    });

  } catch (err) {
    console.error('[MQTT Init Gagal]', err);
    DOM.brokerStatusText.textContent = 'Inisialisasi Gagal';
    DOM.brokerDot.className = 'status-dot dot-red';
    updateConnectionSummary('broker_error');
  }
}

function updateConnectionSummary(state) {
  const textEl = document.getElementById('connectionCombinedText');
  const dotEl = document.getElementById('connectionCombinedDot');
  if (!textEl || !dotEl) return;

  const lastTime = (DOM.lastSeenTime && DOM.lastSeenTime.textContent) ? DOM.lastSeenTime.textContent : '--:--:--';
  const hasTime = lastTime && lastTime !== '--:--:--';

  if (state === 'online') {
    dotEl.className = 'status-dot dot-green';
    textEl.textContent = hasTime ? `Terhubung · ${lastTime}` : 'Terhubung';
  } else if (state === 'broker_error') {
    dotEl.className = 'status-dot dot-red';
    textEl.textContent = hasTime ? `Broker terputus · terakhir ${lastTime}` : 'Broker terputus';
  } else if (state === 'waiting' || state === 'offline') {
    dotEl.className = 'status-dot dot-amber';
    textEl.textContent = hasTime ? `Menunggu ESP32 · terakhir ${lastTime}` : 'Menunggu ESP32';
  } else {
    dotEl.className = 'status-dot dot-amber';
    textEl.textContent = 'Menghubungkan...';
  }
}

// ================= STATUS (LWT) HANDLER =================
function markDeviceOffline() {
  document.body.classList.add('esp32-offline');
  DOM.deviceStatusText.textContent = 'ESP32 OFFLINE';
  DOM.deviceDot.className = 'status-dot dot-red';
  updateConnectionSummary('offline');
  const staleBadge = document.getElementById('tempStaleBadge');
  const lastTime = (DOM.lastSeenTime && DOM.lastSeenTime.textContent) ? DOM.lastSeenTime.textContent : '--:--:--';
  if (staleBadge) {
    staleBadge.textContent = lastTime !== '--:--:--' ? `data terakhir ${lastTime}` : 'belum ada data';
  }
  const statusSentence = document.getElementById('statusSentence');
  const statusReason = document.getElementById('statusReason');
  if (statusSentence) {
    statusSentence.textContent = 'ESP32 tidak merespons.';
    statusSentence.className = 'status-sentence is-danger';
  }
  if (statusReason) {
    statusReason.textContent = lastTime !== '--:--:--'
      ? `Menampilkan data terakhir pukul ${lastTime}. Cek daya, Wi-Fi, dan broker.`
      : 'Cek daya ESP32, koneksi Wi-Fi, dan broker MQTT.';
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
    updateConnectionSummary('online');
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
  updateRawTelemetryView(data, timeLabel);

  // Pastikan status ESP32 dianggap ONLINE jika telemetri masuk
  document.body.classList.remove('no-telemetry', 'esp32-offline');
  if (lastState.deviceOnline !== true) {
    DOM.deviceStatusText.textContent = 'ESP32 ONLINE';
    DOM.deviceDot.className = 'status-dot dot-green';
    lastState.deviceOnline = true;
  }
  updateConnectionSummary('online');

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

  // 8. DYNAMIC CRITICAL ALERT, HATCH BANNERS & STATUS SENTENCE
  updateAlertBanner(temp, doorOpen, sensorError, systemState);
  updateHatchBanner(chickHatched);
  updateStatusSentence(temp, hum, doorOpen, sensorError, chickHatched, heaterRelay, coolingFan, mode);
  resolvePendingCommands({
    mode,
    heaterRelay,
    coolingFan,
    servoAngle,
    alarmMuted,
    hatchMonitorEnabled,
    chickHatched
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
    DOM.tempBadge.textContent = 'Sensor gagal';
    DOM.tempBadge.className = 'status-text-badge badge-danger';
    DOM.tempDiagnostic.textContent = 'Sensor suhu gagal terbaca';
    DOM.tempMeterFill.style.width = '0%';
    return;
  }

  DOM.tempValue.textContent = temp.toFixed(1);

  const percent = Math.min(Math.max(((temp - 32) / 10) * 100, 0), 100);
  DOM.tempMeterFill.style.width = percent + '%';

  if (temp <= 35.0 || temp >= 40.0) {
    DOM.tempBadge.textContent = 'Suhu kritis';
    DOM.tempBadge.className = 'status-text-badge badge-danger';
    DOM.tempMeterFill.className = 'meter-fill fill-amber';
    DOM.tempDiagnostic.textContent = temp <= 35.0 ? 'Di bawah batas kritis 35.0°C' : 'Di atas batas kritis 40.0°C';
  } else if (temp < 37.0) {
    DOM.tempBadge.textContent = 'Pemanasan';
    DOM.tempBadge.className = 'status-text-badge badge-heating';
    DOM.tempMeterFill.className = 'meter-fill fill-amber';
    DOM.tempDiagnostic.textContent = 'Di bawah 37.0°C, pemanas menyala';
  } else if (temp >= 37.0 && temp < 37.5) {
    DOM.tempBadge.textContent = 'Pemanasan';
    DOM.tempBadge.className = 'status-text-badge badge-heating';
    DOM.tempMeterFill.className = 'meter-fill fill-amber';
    DOM.tempDiagnostic.textContent = 'Menuju target 37.5°C';
  } else if (temp > 38.5) {
    DOM.tempBadge.textContent = 'Pendinginan';
    DOM.tempBadge.className = 'status-text-badge badge-cooling';
    DOM.tempMeterFill.className = 'meter-fill fill-cyan';
    DOM.tempDiagnostic.textContent = 'Di atas 38.5°C, kipas menyala';
  } else {
    DOM.tempBadge.textContent = 'Optimal';
    DOM.tempBadge.className = 'status-text-badge badge-optimal';
    DOM.tempMeterFill.className = 'meter-fill';
    DOM.tempDiagnostic.textContent = 'Dalam zona aman 37.0–38.5°C';
  }
}

function updateHumKPI(hum, isError) {
  if (isError || isNaN(hum)) {
    DOM.humValue.textContent = 'ERR';
    DOM.humBadge.textContent = 'Sensor gagal';
    DOM.humBadge.className = 'status-text-badge badge-danger';
    DOM.humDiagnostic.textContent = 'Sensor kelembapan tidak valid';
    DOM.humMeterFill.style.width = '0%';
    return;
  }

  DOM.humValue.textContent = hum.toFixed(1);
  const percent = Math.min(Math.max(((hum - 20) / 70) * 100, 0), 100);
  DOM.humMeterFill.style.width = percent + '%';

  if (hum < 50.0) {
    DOM.humBadge.textContent = 'Rendah';
    DOM.humBadge.className = 'status-text-badge badge-heating';
    DOM.humDiagnostic.textContent = 'Di bawah rentang ideal 50–60%';
  } else if (hum > 60.0) {
    DOM.humBadge.textContent = 'Tinggi';
    DOM.humBadge.className = 'status-text-badge badge-cooling';
    DOM.humDiagnostic.textContent = 'Di atas rentang ideal 50–60%';
  } else {
    DOM.humBadge.textContent = 'Optimal';
    DOM.humBadge.className = 'status-text-badge badge-optimal';
    DOM.humDiagnostic.textContent = 'Rentang ideal 50–60%';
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
    DOM.doorBadge.textContent = 'Terbuka';
    DOM.doorBadge.className = 'status-text-badge badge-danger';
    DOM.doorIcon.textContent = 'Cahaya masuk';
    DOM.doorStatusText.textContent = 'Terbuka';
    DOM.doorStatusText.className = 'metric-value is-danger';
    DOM.doorDiagnostic.textContent = 'Cahaya terdeteksi saat lampu pemanas mati';
  } else {
    DOM.kpiDoorCard.classList.remove('door-open');
    DOM.doorBadge.textContent = 'Aman';
    DOM.doorBadge.className = 'status-text-badge badge-optimal';
    DOM.doorIcon.textContent = 'Gelap';
    DOM.doorStatusText.textContent = 'Tertutup';
    DOM.doorStatusText.className = 'metric-value is-ok';
    DOM.doorDiagnostic.textContent = 'Ruang tertutup rapat';
  }
}

function updateHatchKPI(pirMotion, chickHatched, hatchMonitorEnabled) {
  if (DOM.btnToggleHatchMonitor && DOM.btnHatchMonitorText) {
    if (hatchMonitorEnabled) {
      DOM.btnToggleHatchMonitor.classList.add('active');
      DOM.btnHatchMonitorText.textContent = 'Nonaktifkan monitoring';
    } else {
      DOM.btnToggleHatchMonitor.classList.remove('active');
      DOM.btnHatchMonitorText.textContent = 'Aktifkan monitoring';
    }
  }

  if (!hatchMonitorEnabled) {
    DOM.kpiHatchCard.classList.remove('chick-hatched');
    DOM.hatchBadge.textContent = 'Nonaktif';
    DOM.hatchBadge.className = 'status-text-badge';
    DOM.hatchIcon.textContent = 'Hari 1–17';
    DOM.hatchStatusText.textContent = 'Nonaktif';
    DOM.hatchStatusText.className = 'metric-value is-muted';
    DOM.hatchDiagnostic.textContent = 'Dimatikan selama masa pengeraman awal';
    if (DOM.hatchActionWrap) DOM.hatchActionWrap.style.display = 'none';
  } else {
    if (chickHatched) {
      DOM.kpiHatchCard.classList.add('chick-hatched');
      DOM.hatchBadge.textContent = 'Menetas';
      DOM.hatchBadge.className = 'status-text-badge badge-hatched';
      DOM.hatchIcon.textContent = 'Terkonfirmasi';
      DOM.hatchStatusText.textContent = 'Gerakan terdeteksi';
      DOM.hatchStatusText.className = 'metric-value is-hatch';
      DOM.hatchDiagnostic.textContent = 'Gerakan berkelanjutan > 4 detik';
      if (DOM.hatchActionWrap) DOM.hatchActionWrap.style.display = 'block';
    } else {
      DOM.kpiHatchCard.classList.remove('chick-hatched');
      DOM.hatchBadge.textContent = pirMotion ? 'Gerakan sesaat' : 'Memantau';
      DOM.hatchBadge.className = pirMotion ? 'status-text-badge badge-heating' : 'status-text-badge badge-optimal';
      DOM.hatchIcon.textContent = 'Hari 18–21';
      DOM.hatchStatusText.textContent = 'Memantau';
      DOM.hatchStatusText.className = 'metric-value is-ok';
      DOM.hatchDiagnostic.textContent = 'Filter servo 5 dtk · konfirmasi 4 dtk';
      if (DOM.hatchActionWrap) DOM.hatchActionWrap.style.display = 'none';
    }
  }
}

// ================= ACTUATORS UPDATER =================
function updateActuatorsUI(heater, fan, servoAngle, servoPosition, buzzer, systemState, doorOpen, alarmMuted, muteRemaining, mode) {
  const isManual = (mode === 'MANUAL');

  // 1. Pemanas (satu baris, tombol hanya muncul bila bisa dipakai -> mode MANUAL)
  if (heater) {
    DOM.cardHeater.classList.add('active-heater');
    DOM.heaterStatusText.textContent = 'Menyala';
    DOM.heaterStatusText.className = 'actuator-status-text is-heat';
    DOM.heaterBadge.textContent = 'ON';
  } else {
    DOM.cardHeater.classList.remove('active-heater');
    DOM.heaterStatusText.textContent = 'Mati';
    DOM.heaterStatusText.className = 'actuator-status-text is-muted';
    DOM.heaterBadge.textContent = 'OFF';
  }

  if (DOM.btnToggleHeater && DOM.heaterLockHint) {
    if (isManual) {
      DOM.btnToggleHeater.classList.remove('hidden');
      DOM.btnToggleHeater.disabled = false;
      DOM.btnToggleHeater.className = heater ? 'btn-toggle-manual btn-turn-off' : 'btn-toggle-manual btn-turn-on';
      DOM.btnToggleHeater.textContent = heater ? 'Matikan pemanas' : 'Nyalakan pemanas';
      DOM.heaterLockHint.textContent = 'Kontrol manual aktif';
      DOM.heaterLockHint.className = 'manual-lock-hint unlocked hidden';
    } else {
      DOM.btnToggleHeater.classList.add('hidden');
      DOM.btnToggleHeater.disabled = true;
      DOM.heaterLockHint.textContent = '';
      DOM.heaterLockHint.className = 'manual-lock-hint hidden';
    }
  }

  // 2. Kipas (tombol hanya muncul bila mode MANUAL)
  if (fan) {
    DOM.cardFan.classList.add('active-fan');
    DOM.fanStatusText.textContent = 'Menyala';
    DOM.fanStatusText.className = 'actuator-status-text is-cool';
    DOM.fanBadge.textContent = 'ON';
  } else {
    DOM.cardFan.classList.remove('active-fan');
    DOM.fanStatusText.textContent = 'Mati';
    DOM.fanStatusText.className = 'actuator-status-text is-muted';
    DOM.fanBadge.textContent = 'OFF';
  }

  if (DOM.btnToggleFan && DOM.fanLockHint) {
    if (isManual) {
      DOM.btnToggleFan.classList.remove('hidden');
      DOM.btnToggleFan.disabled = false;
      DOM.btnToggleFan.className = fan ? 'btn-toggle-manual btn-turn-off' : 'btn-toggle-manual btn-turn-on';
      DOM.btnToggleFan.textContent = fan ? 'Matikan kipas' : 'Nyalakan kipas';
      DOM.fanLockHint.textContent = 'Kontrol manual aktif';
      DOM.fanLockHint.className = 'manual-lock-hint unlocked hidden';
    } else {
      DOM.btnToggleFan.classList.add('hidden');
      DOM.btnToggleFan.disabled = true;
      DOM.fanLockHint.textContent = '';
      DOM.fanLockHint.className = 'manual-lock-hint hidden';
    }
  }

  // 3. Servo 3-Posisi
  const posNice = servoPosition === 'KIRI' ? 'Kiri' : (servoPosition === 'KANAN' ? 'Kanan' : 'Tengah');
  DOM.servoAngleText.textContent = `${posNice} ${servoAngle}°`;

  if (DOM.servoPosLeft && DOM.servoPosCenter && DOM.servoPosRight) {
    DOM.servoPosLeft.classList.toggle('active', servoPosition === 'KIRI' || servoAngle === 45);
    DOM.servoPosCenter.classList.toggle('active', servoPosition === 'TENGAH' || servoAngle === 90);
    DOM.servoPosRight.classList.toggle('active', servoPosition === 'KANAN' || servoAngle === 135);
  }

  // 4. Alarm & Hitung Mundur di dalam tombol
  const isAlarmTriggered = buzzer || doorOpen || systemState === 'CRITICAL' || systemState === 'SENSOR_ERROR';
  if (isAlarmTriggered || alarmMuted) {
    DOM.cardBuzzer.classList.add('active-alarm');
    if (alarmMuted) {
      const sisaStr = muteRemaining > 0 ? `Alarm dibisukan, ${muteRemaining} dtk lagi` : 'Alarm dibisukan';
      DOM.buzzerStatusText.textContent = sisaStr;
      DOM.buzzerStatusText.className = 'actuator-status-text is-heat';
      if (DOM.btnMuteAlarmText) DOM.btnMuteAlarmText.textContent = muteRemaining > 0 ? `Dibisukan (${muteRemaining} dtk)` : 'Dibisukan';
    } else if (buzzer) {
      DOM.buzzerStatusText.textContent = doorOpen ? 'Berbunyi (pintu terbuka)' : 'Berbunyi (kondisi kritis)';
      DOM.buzzerStatusText.className = 'actuator-status-text is-danger';
      if (DOM.btnMuteAlarmText) DOM.btnMuteAlarmText.textContent = 'Bisukan alarm (30 dtk)';
    } else {
      DOM.buzzerStatusText.textContent = 'Senyap';
      DOM.buzzerStatusText.className = 'actuator-status-text is-muted';
      if (DOM.btnMuteAlarmText) DOM.btnMuteAlarmText.textContent = 'Bisukan alarm (30 dtk)';
    }
  } else {
    DOM.cardBuzzer.classList.remove('active-alarm');
    DOM.buzzerStatusText.textContent = 'Senyap';
    DOM.buzzerStatusText.className = 'actuator-status-text is-muted';
    if (DOM.btnMuteAlarmText) DOM.btnMuteAlarmText.textContent = 'Bisukan alarm (30 dtk)';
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
  updateRawCommandView(cmdObj);
}

function sendTurnServo() {
  sendCommand({ cmd: 'TURN_SERVO' });
  addActivityLog('SERVO', 'COMMAND', 'Perintah manual "TURN_SERVO" dikirim ke ESP32');
  setCommandPending('servo', 'servoFeedback', (s) => s.servoAngle !== lastState.servoAngle);
}

function sendMuteAlarm() {
  sendCommand({ cmd: 'MUTE_ALARM' });
  addActivityLog('ALARM', 'MUTE 30s', 'Perintah mute alarm 30 detik dikirim ke ESP32');
  setCommandPending('buzzer', 'buzzerFeedback', (s) => s.alarmMuted === true);
}

function sendSetMode(mode) {
  if (mode !== 'AUTO' && mode !== 'MANUAL') return;
  sendCommand({ cmd: 'SET_MODE', value: mode });
  addActivityLog('MODE', 'SET_MODE', `Perintah ganti mode ke ${mode} dikirim ke ESP32`);
  setCommandPending('heater', 'heaterFeedback', (s) => s.mode === mode);
}

function toggleManualHeater() {
  if (lastState.mode !== 'MANUAL') {
    alert('Kontrol manual lampu hanya dapat digunakan pada mode MANUAL! Ubah mode terlebih dahulu.');
    return;
  }
  const targetState = !lastState.heater;
  sendCommand({ cmd: 'SET_HEATER', value: targetState });
  addActivityLog('HEATER', targetState ? 'SET ON' : 'SET OFF', `Perintah manual pemanas ${targetState ? 'ON' : 'OFF'} dikirim`);
  setCommandPending('heater', 'heaterFeedback', (s) => s.heaterRelay === targetState);
}

function toggleManualFan() {
  if (lastState.mode !== 'MANUAL') {
    alert('Kontrol manual kipas hanya dapat digunakan pada mode MANUAL! Ubah mode terlebih dahulu.');
    return;
  }
  const targetState = !lastState.fan;
  sendCommand({ cmd: 'SET_FAN', value: targetState });
  addActivityLog('FAN', targetState ? 'SET ON' : 'SET OFF', `Perintah manual kipas ${targetState ? 'ON' : 'OFF'} dikirim`);
  setCommandPending('fan', 'fanFeedback', (s) => s.coolingFan === targetState);
}

function toggleHatchMonitor() {
  const targetState = !lastState.hatchMonitorEnabled;
  sendCommand({ cmd: 'SET_HATCH_MONITOR', value: targetState });
  addActivityLog('HATCH', targetState ? 'ENABLE' : 'DISABLE', `Perintah monitoring penetasan PIR: ${targetState ? 'AKTIF (Hari 18-21)' : 'NONAKTIF (Hari 1-17)'} dikirim`);
  setCommandPending('hatch', 'hatchFeedback', (s) => s.hatchMonitorEnabled === targetState);
}

function sendResetHatch() {
  sendCommand({ cmd: 'RESET_HATCH' });
  addActivityLog('HATCH', 'RESET', 'Perintah "RESET_HATCH" dikirim ke ESP32');
  setCommandPending('hatch', 'hatchFeedback', (s) => s.chickHatched === false);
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

// ================= STATUS SENTENCE & SEBAB =================
function updateStatusSentence(temp, hum, doorOpen, sensorError, chickHatched, heaterRelay, coolingFan, mode) {
  const el = document.getElementById('statusSentence');
  const reasonEl = document.getElementById('statusReason');
  const blockEl = document.getElementById('statusBlock');
  if (!el) return;

  const setAlertRole = (isAlert) => {
    if (!blockEl) return;
    if (isAlert) blockEl.setAttribute('role', 'alert');
    else blockEl.removeAttribute('role');
  };

  if (sensorError || isNaN(temp)) {
    setAlertRole(true);
    el.textContent = 'Perlu perhatian: sensor suhu gagal dibaca.';
    el.className = 'status-sentence is-danger';
    if (reasonEl) reasonEl.textContent = 'Sensor suhu gagal dibaca. Pemanas dimatikan dan kipas dinyalakan demi keamanan.';
    return;
  }
  if (doorOpen) {
    setAlertRole(true);
    el.textContent = `Perlu perhatian: pintu terbuka. Suhu ${temp.toFixed(1)}°C.`;
    el.className = 'status-sentence is-danger';
    if (reasonEl) reasonEl.textContent = 'Pintu terbuka. Cahaya terdeteksi saat lampu pemanas mati.';
    return;
  }
  if (temp <= 35.0 || temp >= 40.0) {
    setAlertRole(true);
    el.textContent = `Perlu perhatian: suhu kritis ${temp.toFixed(1)}°C.`;
    el.className = 'status-sentence is-danger';
    if (reasonEl) reasonEl.textContent = temp <= 35.0 ? 'Suhu di bawah batas kritis 35.0°C.' : 'Suhu di atas batas kritis 40.0°C.';
    return;
  }

  setAlertRole(false);
  if (chickHatched) {
    el.textContent = `Kemungkinan anak ayam menetas. Suhu ${temp.toFixed(1)}°C.`;
    el.className = 'status-sentence is-hatch';
    if (reasonEl) reasonEl.textContent = 'Gerakan terdeteksi, kemungkinan anak ayam menetas.';
    return;
  }

  if (mode === 'MANUAL') {
    el.textContent = `Mode manual. Suhu ${temp.toFixed(1)}°C, pintu tertutup.`;
    el.className = 'status-sentence is-normal';
    if (reasonEl) reasonEl.textContent = 'Mode manual. Kontrol suhu otomatis dan putar rak dijeda.';
    return;
  }

  if (heaterRelay) {
    el.textContent = `Pemanas menyala. Suhu ${temp.toFixed(1)}°C, pintu tertutup.`;
    el.className = 'status-sentence is-heat';
    if (reasonEl) reasonEl.textContent = 'Pemanas menyala karena suhu di bawah 37.0°C.';
    return;
  }

  if (coolingFan) {
    el.textContent = `Kipas menyala. Suhu ${temp.toFixed(1)}°C, pintu tertutup.`;
    el.className = 'status-sentence is-cool';
    if (reasonEl) reasonEl.textContent = 'Kipas menyala karena suhu di atas 38.5°C.';
    return;
  }

  el.textContent = `Semua aman. Suhu ${temp.toFixed(1)}°C, pintu tertutup.`;
  el.className = 'status-sentence is-normal';
  if (reasonEl) reasonEl.textContent = 'Suhu dalam rentang aman (37.0–38.5°C).';
}

// ================= COMMAND PENDING FEEDBACK =================
const pendingCommands = {};

function setCommandPending(key, feedbackId, checkFn) {
  if (!mqttClient || !mqttClient.connected) return;
  const el = document.getElementById(feedbackId);
  if (!el) return;

  if (pendingCommands[key] && pendingCommands[key].timer) {
    clearTimeout(pendingCommands[key].timer);
  }

  el.textContent = 'Perintah terkirim · menunggu alat';
  el.className = 'cmd-feedback';

  const timer = setTimeout(() => {
    el.textContent = 'Alat belum merespons';
    el.className = 'cmd-feedback is-timeout';
    delete pendingCommands[key];
  }, 6000);

  pendingCommands[key] = { feedbackId, checkFn, timer };
}

function resolvePendingCommands(snapshot) {
  Object.keys(pendingCommands).forEach((key) => {
    const entry = pendingCommands[key];
    if (entry.checkFn(snapshot)) {
      clearTimeout(entry.timer);
      const el = document.getElementById(entry.feedbackId);
      if (el) el.className = 'cmd-feedback hidden';
      delete pendingCommands[key];
    }
  });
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
  const headerChip = document.getElementById('headerCycleSummary');
  if (!dayEl || !phaseEl) return;

  if (!dateStr) {
    currentCycleDay = null;
    dayEl.textContent = 'Siklus 21 hari belum diatur';
    phaseEl.textContent = 'Fase pengeraman (hari 1–17)';
    phaseEl.classList.remove('is-hatch-phase');
    if (headerChip) {
      headerChip.textContent = '';
      headerChip.classList.add('hidden');
    }
    updateCycleSuggestion(lastState.hatchMonitorEnabled);
    return;
  }

  const start = new Date(dateStr + 'T00:00:00');
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const diffDays = Math.floor((today - start) / 86400000) + 1;
  currentCycleDay = Math.max(1, diffDays);

  const clampedDay = Math.min(currentCycleDay, 21);
  const summaryText = currentCycleDay > 21
    ? `Hari ke-${currentCycleDay} (lewat siklus)`
    : `Hari ke-${clampedDay} dari 21`;
  dayEl.textContent = summaryText;

  if (headerChip) {
    headerChip.textContent = summaryText;
    headerChip.classList.remove('hidden');
  }

  if (currentCycleDay >= 18) {
    phaseEl.textContent = 'Fase penetasan (hari 18–21)';
    phaseEl.classList.add('is-hatch-phase');
  } else {
    phaseEl.textContent = 'Fase pengeraman (hari 1–17)';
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

// ================= MODE TEKNIS & DATA MENTAH & TAB LACI =================
function setDrawerTab(tabName) {
  const tabs = [
    { name: 'log', btn: 'tabBtnLog', panel: 'tabPanelLog' },
    { name: 'raw', btn: 'tabBtnRaw', panel: 'tabPanelRaw' },
    { name: 'cycle', btn: 'tabBtnCycle', panel: 'tabPanelCycle' }
  ];
  tabs.forEach((t) => {
    const btnEl = document.getElementById(t.btn);
    const panelEl = document.getElementById(t.panel);
    const active = (t.name === tabName);
    if (btnEl) {
      btnEl.classList.toggle('active', active);
      btnEl.setAttribute('aria-selected', active ? 'true' : 'false');
    }
    if (panelEl) {
      panelEl.classList.toggle('hidden', !active);
    }
  });
}

function initDrawerTabs() {
  const map = [
    ['tabBtnLog', 'log'],
    ['tabBtnRaw', 'raw'],
    ['tabBtnCycle', 'cycle']
  ];
  map.forEach(([id, tabName]) => {
    const btn = document.getElementById(id);
    if (btn) btn.addEventListener('click', () => setDrawerTab(tabName));
  });

  const copyBtn = document.getElementById('btnCopyRawTelemetry');
  if (copyBtn) {
    copyBtn.addEventListener('click', () => {
      const pre = document.getElementById('rawTelemetryPre');
      if (!pre || !navigator.clipboard) return;
      navigator.clipboard.writeText(pre.textContent).then(() => {
        copyBtn.textContent = 'Tersalin';
        setTimeout(() => { copyBtn.textContent = 'Salin JSON'; }, 1500);
      }).catch(() => {});
    });
  }
}

function applyTechMode(enabled) {
  document.body.classList.toggle('tech-mode', enabled);
  const btn = document.getElementById('btnTechMode');
  if (btn) btn.setAttribute('aria-pressed', enabled ? 'true' : 'false');

  const techConn = document.getElementById('techHeaderConnection');
  if (techConn) techConn.classList.toggle('hidden', !enabled);

  const labels = {
    tempTitleLabel: enabled ? 'Suhu ruang inkubator (DHT22 · GPIO 4)' : 'Suhu ruang inkubator',
    humTitleLabel: enabled ? 'Kelembapan (DHT22 · GPIO 4)' : 'Kelembapan',
    doorTitleLabel: enabled ? 'Pintu inkubator (LDR · GPIO 34)' : 'Pintu inkubator',
    hatchTitleLabel: enabled ? 'Monitor penetasan (PIR · GPIO 14)' : 'Monitor penetasan',
    heaterTitleLabel: enabled ? 'Pemanas (Relay · GPIO 18)' : 'Pemanas',
    fanTitleLabel: enabled ? 'Kipas pendingin (Relay · GPIO 27)' : 'Kipas pendingin',
    servoTitleLabel: enabled ? 'Rak pembalik telur (Servo · GPIO 13)' : 'Rak pembalik telur',
    buzzerTitleLabel: enabled ? 'Alarm (Buzzer · GPIO 17)' : 'Alarm'
  };
  Object.keys(labels).forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.textContent = labels[id];
  });

  if (enabled) {
    const drawer = document.getElementById('logsSection');
    if (drawer) drawer.open = true;
    setDrawerTab('raw');
  }
}

function initTechMode() {
  const btn = document.getElementById('btnTechMode');
  if (!btn) return;
  applyTechMode(false);
  btn.addEventListener('click', () => {
    const next = !document.body.classList.contains('tech-mode');
    applyTechMode(next);
  });
}

function updateRawTelemetryView(data, timeLabel) {
  const pre = document.getElementById('rawTelemetryPre');
  if (!pre) return;
  pre.textContent = `// Diterima ${timeLabel} (${MQTT_CONFIG.topics.telemetry})\n` + JSON.stringify(data, null, 2);
}

function updateRawCommandView(cmdObj) {
  const pre = document.getElementById('rawCommandPre');
  if (!pre) return;
  const nowStr = new Date().toTimeString().split(' ')[0];
  pre.textContent = `// Dikirim ${nowStr} (${MQTT_CONFIG.topics.command})\n` + JSON.stringify(cmdObj, null, 2);
}
