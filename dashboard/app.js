/**
 * EGG-GUARD IoT - SMART EGG INCUBATOR DASHBOARD
 * Protocols: MQTT over WebSockets (wss://broker.emqx.io:8084/mqtt)
 * Charts: Chart.js Real-Time Dual Line Chart with Threshold Lines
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
    telemetry: 'incubator/esp32-01/telemetry', // Sensor & Actuator JSON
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
  buzzer: null,
  systemState: null,
  lampFailure: null,
  sensorError: null,
  deviceOnline: null
};

// ================= DOM ELEMENTS =================
const DOM = {
  banner: document.getElementById('criticalAlertBanner'),
  alertTitle: document.getElementById('alertTitle'),
  alertMessage: document.getElementById('alertMessage'),
  bannerMuteBtn: document.getElementById('bannerMuteBtn'),

  brokerDot: document.getElementById('brokerDot'),
  brokerStatusText: document.getElementById('brokerStatusText'),
  deviceDot: document.getElementById('deviceDot'),
  deviceStatusText: document.getElementById('deviceStatusText'),
  modeText: document.getElementById('modeText'),
  lastSeenTime: document.getElementById('lastSeenTime'),

  tempValue: document.getElementById('tempValue'),
  tempBadge: document.getElementById('tempBadge'),
  tempMeterFill: document.getElementById('tempMeterFill'),
  tempDiagnostic: document.getElementById('tempDiagnostic'),

  humValue: document.getElementById('humValue'),
  humBadge: document.getElementById('humBadge'),
  humMeterFill: document.getElementById('humMeterFill'),
  humDiagnostic: document.getElementById('humDiagnostic'),

  ldrValue: document.getElementById('ldrValue'),
  ldrBadge: document.getElementById('ldrBadge'),
  ldrMeterFill: document.getElementById('ldrMeterFill'),
  ldrDiagnostic: document.getElementById('ldrDiagnostic'),

  cardHeater: document.getElementById('cardHeater'),
  heaterStatusText: document.getElementById('heaterStatusText'),
  heaterBadge: document.getElementById('heaterBadge'),

  cardFan: document.getElementById('cardFan'),
  fanIconSvg: document.getElementById('fanIconSvg'),
  fanStatusText: document.getElementById('fanStatusText'),
  fanBadge: document.getElementById('fanBadge'),

  cardServo: document.getElementById('cardServo'),
  servoAngleText: document.getElementById('servoAngleText'),
  btnTurnServo: document.getElementById('btnTurnServo'),

  cardBuzzer: document.getElementById('cardBuzzer'),
  buzzerStatusText: document.getElementById('buzzerStatusText'),
  btnMuteAlarm: document.getElementById('btnMuteAlarm'),

  btnModeAuto: document.getElementById('btnModeAuto'),
  btnModeManual: document.getElementById('btnModeManual'),

  logTableBody: document.getElementById('logTableBody'),
  emptyLogRow: document.getElementById('emptyLogRow'),
  logCounter: document.getElementById('logCounter')
};

// ================= INITIALIZATION =================
document.addEventListener('DOMContentLoaded', () => {
  initChart();
  initMQTT();

  DOM.bannerMuteBtn.addEventListener('click', sendMuteAlarm);
});

// ================= CHART SETUP (Chart.js) =================
function initChart() {
  const ctx = document.getElementById('telemetryChart').getContext('2d');

  // Custom Plugin untuk Menggambar Garis Batas Ambang (Threshold Lines) 37.5°C & 38.5°C
  const thresholdLinesPlugin = {
    id: 'thresholdLinesPlugin',
    afterDraw: (chart) => {
      const yAxis = chart.scales['yTemp'];
      if (!yAxis) return;

      const ctx = chart.ctx;
      const chartArea = chart.chartArea;
      const thresholds = [
        { val: 37.5, label: 'Batas Bawah 37.5°C', color: '#10B981' },
        { val: 38.5, label: 'Batas Atas 38.5°C', color: '#10B981' }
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
  const ldr = parseInt(sensors.ldr_raw, 10);

  const heaterRelay = !!actuators.heater_relay;
  const coolingFan = !!actuators.cooling_fan;
  const servoAngle = parseInt(actuators.servo_angle, 10) || 0;
  const buzzerAlarm = !!actuators.buzzer_alarm;

  const systemState = diag.system_state || 'OPTIMAL';
  const lampFailure = !!diag.lamp_failure;
  const sensorError = !!diag.sensor_error;

  // 1. UPDATE MODE UI & DETECT CHANGE
  updateModeUI(mode);
  if (lastState.mode !== null && lastState.mode !== mode) {
    addActivityLog('MODE', mode, `Mode operasi inkubator diubah menjadi ${mode}`);
  }
  lastState.mode = mode;

  // 2. UPDATE KPI SUHU
  updateTempKPI(temp, systemState, sensorError);

  // 3. UPDATE KPI KELEMBAPAN
  updateHumKPI(hum, sensorError);

  // 4. UPDATE KPI STATUS LAMPU (LDR)
  updateLdrKPI(ldr, heaterRelay, lampFailure);

  // 5. UPDATE CHART
  if (!isNaN(temp) && !isNaN(hum)) {
    updateChart(timeLabel, temp, hum);
  }

  // 6. UPDATE AKTUATOR & DETEKSI EVENT PERUBAHAN
  updateActuatorsUI(heaterRelay, coolingFan, servoAngle, buzzerAlarm, systemState);

  // 7. DYNAMIC CRITICAL ALERT BANNER
  updateAlertBanner(temp, lampFailure, sensorError, systemState);

  // 8. LOG PERUBAHAN EVENT PENTING
  if (lastState.heater !== null && lastState.heater !== heaterRelay) {
    addActivityLog('HEATER', heaterRelay ? 'ON' : 'OFF',
      heaterRelay ? `Relay pemanas aktif (Suhu: ${temp}°C < 37.5°C)` : `Relay pemanas mati (Suhu: ${temp}°C)`);
  }
  lastState.heater = heaterRelay;

  if (lastState.fan !== null && lastState.fan !== coolingFan) {
    addActivityLog('FAN', coolingFan ? 'ON' : 'OFF',
      coolingFan ? `Kipas pendingin DC aktif (Suhu: ${temp}°C > 38.5°C)` : `Kipas pendingin DC mati (Suhu normal: ${temp}°C)`);
  }
  lastState.fan = coolingFan;

  if (lastState.servoAngle !== null && lastState.servoAngle !== servoAngle) {
    addActivityLog('SERVO', `${servoAngle}°`, `Rak telur berputar ke posisi sudut ${servoAngle}°`);
  }
  lastState.servoAngle = servoAngle;

  if (lastState.lampFailure !== null && lastState.lampFailure !== lampFailure) {
    if (lampFailure) {
      addActivityLog('ALARM', 'RUSAK', 'Kerusakan Lampu Pemanas! Relay aktif tapi sensor LDR gelap (< 500 ADC)');
    } else {
      addActivityLog('ALARM', 'RESOLVED', 'Kondisi lampu pemanas kembali normal');
    }
  }
  lastState.lampFailure = lampFailure;

  if (lastState.systemState !== null && lastState.systemState !== systemState) {
    addActivityLog('SYSTEM', systemState, `Status inkubator berubah menjadi ${systemState} (T: ${temp}°C, H: ${hum}%)`);
  }
  lastState.systemState = systemState;
}

// ================= KPI UPDATERS =================
function updateTempKPI(temp, systemState, isError) {
  if (isError || isNaN(temp)) {
    DOM.tempValue.textContent = 'ERR';
    DOM.tempBadge.textContent = 'ERROR';
    DOM.tempBadge.className = 'kpi-badge badge-danger';
    DOM.tempDiagnostic.textContent = 'Sensor DHT22 gagal terbaca!';
    DOM.tempMeterFill.style.width = '0%';
    return;
  }

  DOM.tempValue.textContent = temp.toFixed(1);

  // Persentase fill range 32°C s.d 42°C (span 10°C)
  const percent = Math.min(Math.max(((temp - 32) / 10) * 100, 0), 100);
  DOM.tempMeterFill.style.width = percent + '%';

  if (temp <= 35.0 || temp >= 40.0) {
    DOM.tempBadge.textContent = 'KRITIS';
    DOM.tempBadge.className = 'kpi-badge badge-danger';
    DOM.tempMeterFill.className = 'meter-fill fill-amber';
    DOM.tempDiagnostic.textContent = temp <= 35.0 ? 'Suhu terlalu dingin (<=35.0°C)!' : 'Suhu terlalu panas (>=40.0°C)!';
  } else if (temp < 37.5) {
    DOM.tempBadge.textContent = 'HEATING';
    DOM.tempBadge.className = 'kpi-badge badge-heating';
    DOM.tempMeterFill.className = 'meter-fill fill-amber';
    DOM.tempDiagnostic.textContent = 'Suhu di bawah ideal, pemanas bekerja';
  } else if (temp > 38.5) {
    DOM.tempBadge.textContent = 'COOLING';
    DOM.tempBadge.className = 'kpi-badge badge-cooling';
    DOM.tempMeterFill.className = 'meter-fill fill-blue';
    DOM.tempDiagnostic.textContent = 'Suhu di atas ideal, pendinginan aktif';
  } else {
    DOM.tempBadge.textContent = 'OPTIMAL';
    DOM.tempBadge.className = 'kpi-badge badge-optimal';
    DOM.tempMeterFill.className = 'meter-fill';
    DOM.tempDiagnostic.textContent = 'Suhu dalam batas ideal penetasan (37.5 - 38.5°C)';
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
    DOM.humDiagnostic.textContent = 'Udara kering, perlu peningkatan kelembapan';
  } else if (hum > 60.0) {
    DOM.humBadge.textContent = 'TINGGI';
    DOM.humBadge.className = 'kpi-badge badge-cooling';
    DOM.humDiagnostic.textContent = 'Kelembapan berlebih di atas ideal 60%';
  } else {
    DOM.humBadge.textContent = 'OPTIMAL';
    DOM.humBadge.className = 'kpi-badge badge-optimal';
    DOM.humDiagnostic.textContent = 'Kelembapan ideal untuk cangkang (50% - 60%)';
  }
}

function updateLdrKPI(ldr, heaterRelay, lampFailure) {
  DOM.ldrValue.textContent = isNaN(ldr) ? '----' : ldr;

  const percent = Math.min(Math.max((ldr / 4095) * 100, 0), 100);
  DOM.ldrMeterFill.style.width = percent + '%';

  if (lampFailure) {
    DOM.ldrBadge.textContent = 'RUSAK / GAGAL';
    DOM.ldrBadge.className = 'kpi-badge badge-danger';
    DOM.ldrDiagnostic.textContent = 'Relay ON tapi LDR < 500 (Lampu putus/rusak!)';
  } else if (!heaterRelay && ldr < 500) {
    DOM.ldrBadge.textContent = 'PADAM';
    DOM.ldrBadge.className = 'kpi-badge badge-cooling';
    DOM.ldrDiagnostic.textContent = 'Lampu standby dalam keadaan padam';
  } else {
    DOM.ldrBadge.textContent = 'NORMAL';
    DOM.ldrBadge.className = 'kpi-badge badge-normal';
    DOM.ldrDiagnostic.textContent = heaterRelay ? 'Lampu pemanas menyala terang' : 'Kondisi cahaya ambien terdeteksi normal';
  }
}

// ================= ACTUATORS UPDATER =================
function updateActuatorsUI(heater, fan, servoAngle, buzzer, systemState) {
  // Heater Relay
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

  // Cooling Fan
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

  // Servo Angle
  DOM.servoAngleText.textContent = `${servoAngle}°`;

  // Buzzer Alarm
  if (systemState === 'CRITICAL') {
    DOM.cardBuzzer.classList.add('active-alarm');
    if (buzzer) {
      DOM.buzzerStatusText.textContent = 'BUNYI (1000Hz)';
      DOM.buzzerStatusText.style.color = '#EF4444';
    } else {
      DOM.buzzerStatusText.textContent = 'DI-MUTE SEMENTARA';
      DOM.buzzerStatusText.style.color = '#F59E0B';
    }
  } else {
    DOM.cardBuzzer.classList.remove('active-alarm');
    DOM.buzzerStatusText.textContent = 'SENYAP (AMAN)';
    DOM.buzzerStatusText.style.color = '#FFFFFF';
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

// ================= CRITICAL ALERT BANNER =================
function updateAlertBanner(temp, lampFailure, sensorError, systemState) {
  const isCriticalTemp = !sensorError && (temp <= 35.0 || temp >= 40.0);
  const isAbnormal = lampFailure || sensorError || isCriticalTemp || systemState === 'CRITICAL';

  if (!isAbnormal) {
    DOM.banner.classList.add('hidden');
    return;
  }

  DOM.banner.classList.remove('hidden');

  let reasons = [];
  if (lampFailure) {
    reasons.push('Kerusakan Lampu Pemanas Terdeteksi (Relay ON namun LDR < 500 ADC)!');
  }
  if (sensorError) {
    reasons.push('Sensor DHT22 gagal membaca data suhu/kelembapan!');
  }
  if (isCriticalTemp) {
    if (temp <= 35.0) {
      reasons.push(`Suhu terlalu dingin (${temp.toFixed(1)}°C <= 35.0°C), bahaya kematian embrio!`);
    } else if (temp >= 40.0) {
      reasons.push(`Suhu terlalu panas (${temp.toFixed(1)}°C >= 40.0°C), bahaya overheat penetasan!`);
    }
  }

  DOM.alertTitle.textContent = `PERINGATAN KRITIS: Inkubator Berstatus ${systemState}`;
  DOM.alertMessage.textContent = reasons.join(' | ') || 'Kondisi parameter inkubator di luar ambang toleransi aman.';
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

  row.innerHTML = `
    <td class="time-cell font-mono">${timeStr}</td>
    <td><span class="log-badge ${badgeClass}">${category}</span></td>
    <td><strong class="font-mono">${status}</strong></td>
    <td>${message}</td>
  `;

  // Sisipkan di baris paling atas
  DOM.logTableBody.insertBefore(row, DOM.logTableBody.firstChild);

  logCount++;
  DOM.logCounter.textContent = `${logCount} events`;

  // Batasi maksimal 100 entri log di DOM agar memori browser tetap ringan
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
  addActivityLog('ALARM', 'MUTE', 'Perintah "MUTE_ALARM" dikirim ke ESP32');
}

function sendSetMode(mode) {
  if (mode !== 'AUTO' && mode !== 'MANUAL') return;
  sendCommand({ cmd: 'SET_MODE', value: mode });
  addActivityLog('MODE', 'SET_MODE', `Perintah ganti mode ke ${mode} dikirim ke ESP32`);
}
