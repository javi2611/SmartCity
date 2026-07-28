// Telecomunicaciones: emisión y recepción, enlaces punto a punto y tráfico.
//
// Decisión de diseño importante: el servidor NO envía bins de FFT.
// Envía el modelo de portadoras (frecuencia, ancho, potencia) y el piso de
// ruido; el cliente sintetiza y dibuja el espectro. Mandar 1024 bins a 20 Hz
// son ~150 kB/s de JSON y basta para saturar el WebSocket y la CPU de la Pi.

import { lag, clamp } from '../../packages/sim-core/engine.js';

const ENLACES = [
  { id: 1, nombre: 'EB-01 ↔ EB-02', f: 2412, bw: 20, pot: 27, dist: 8.4 },
  { id: 2, nombre: 'EB-02 ↔ Núcleo', f: 2437, bw: 20, pot: 25, dist: 5.1 },
  { id: 3, nombre: 'Enlace 5,8 GHz', f: 2462, bw: 40, pot: 30, dist: 14.2 },
  { id: 4, nombre: 'Respaldo satelital', f: 2484, bw: 10, pot: 22, dist: 36000 },
];

export const tags = {
  'RF-01.RSSI': { label: 'RSSI enlace 1', u: 'dBm', dec: 1, band: { loWarn: -78, loAlarm: -88 }, prio: 2, noise: 0.25 },
  'RF-02.RSSI': { label: 'RSSI enlace 2', u: 'dBm', dec: 1, band: { loWarn: -78, loAlarm: -88 }, prio: 2, noise: 0.25 },
  'RF-03.RSSI': { label: 'RSSI enlace 3', u: 'dBm', dec: 1, band: { loWarn: -78, loAlarm: -88 }, prio: 2, noise: 0.3 },
  'RF-04.RSSI': { label: 'RSSI respaldo', u: 'dBm', dec: 1, band: { loWarn: -92, loAlarm: -99 }, prio: 3, noise: 0.3 },
  'RF-01.SNR': { label: 'SNR enlace 1', u: 'dB', dec: 1, band: { loWarn: 14, loAlarm: 8 }, prio: 1, noise: 0.2 },
  'RF-02.SNR': { label: 'SNR enlace 2', u: 'dB', dec: 1, band: { loWarn: 14, loAlarm: 8 }, prio: 1, noise: 0.2 },
  'RF-03.SNR': { label: 'SNR enlace 3', u: 'dB', dec: 1, band: { loWarn: 14, loAlarm: 8 }, prio: 1, noise: 0.25 },
  'RF-04.SNR': { label: 'SNR respaldo', u: 'dB', dec: 1, band: { loWarn: 9, loAlarm: 5 }, prio: 2, noise: 0.25 },
  'RF.BER':    { label: 'Tasa de error', u: '', dec: 8, band: { hiWarn: 1e-5, hiAlarm: 1e-3 }, prio: 1, min: 0 },
  'RF.MOD':    { label: 'Modulación', u: '' },

  'NET.TX':  { label: 'Transmisión', u: 'Mbps', dec: 1, min: 0, noise: 1.2 },
  'NET.RX':  { label: 'Recepción', u: 'Mbps', dec: 1, min: 0, noise: 1.0 },
  'NET.USO': { label: 'Ocupación del enlace', u: '%', dec: 1, band: { hiWarn: 80, hiAlarm: 93 }, prio: 2, min: 0 },
  'NET.LAT': { label: 'Latencia', u: 'ms', dec: 1, band: { hiWarn: 60, hiAlarm: 120 }, prio: 2, min: 0, noise: 0.4 },
  'NET.JIT': { label: 'Jitter', u: 'ms', dec: 1, band: { hiWarn: 12, hiAlarm: 25 }, prio: 3, min: 0, noise: 0.2 },

  'SPEC.NOISE': { label: 'Piso de ruido', u: 'dBm', dec: 1, band: { hiWarn: -96, hiAlarm: -88 }, prio: 2, noise: 0.15 },
  'SPEC.MODEL': { label: 'Modelo espectral', u: '' },
  'LNK.STATES': { label: 'Estado de enlaces', u: '' },
  'SYS.EVENT':  { label: 'Evento', u: '' },
};

/** Tráfico diario: valle nocturno, meseta laboral, peak de streaming nocturno. */
function trafico(h) {
  const g = (c, w, a) => a * Math.exp(-((h - c) ** 2) / (2 * w * w));
  return 90 + g(11, 3.2, 180) + g(22, 2.2, 260) + g(16, 2.6, 120);
}

export const model = {
  scenarios: {
    normal: 'Operación normal',
    interferencia: 'Interferencia de banda ancha',
    lluvia: 'Desvanecimiento por lluvia en 5,8 GHz',
    caida: 'Caída de enlace y conmutación a respaldo',
    congestion: 'Congestión de tráfico',
  },

  init(ctx) {
    const s = ctx.state;
    s.piso = -104;
    s.rssi = [-62, -58, -67, -91];
    s.fade = 0;
    s.jam = { on: 0, f: 2450, bw: 55, p: -118 };
    s.enlaces = [1, 1, 1, 0];       // el respaldo arranca en frío
    s.tx = 140; s.rx = 210;
    s.lat = 18; s.jit = 3.2;
    s.ber = 1e-9;
    s.pot = ENLACES.map((e) => e.pot);
    s.evento = '––';
  },
  reset(ctx) {
    const s = ctx.state;
    s.enlaces = [1, 1, 1, 0];
    s.pot = ENLACES.map((e) => e.pot);
    s.rssi = [-62, -58, -67, -91]; s.ber = 1e-9; s.tx = 120; s.rx = 190;
  },

  step(ctx, dt, dtR) {
    const s = ctx.state;
    const h = ctx.hourOfDay();
    const sc = ctx.scenario();
    const es = ctx.estop();
    const t = ctx.scenarioT();

    /* ---------- apagado: las portadoras caen una a una ---------- */
    if (es.active) {
      s.evento = 'Portadoras apagadas';
      for (let i = 0; i < 4; i++) if (es.phase >= i) s.pot[i] = lag(s.pot[i], -60, 0.9, dtR);
      s.enlaces = s.enlaces.map((v, i) => (es.phase >= i ? 0 : v));
      s.tx = lag(s.tx, 0, 1.2, dtR); s.rx = lag(s.rx, 0, 1.2, dtR);
      for (let i = 0; i < 4; i++) s.rssi[i] = lag(s.rssi[i], -115, 1.2, dtR);
      s.jam.on = lag(s.jam.on, 0, 1, dtR);
      s.ber = 0.5; s.uso = 0;
      for (let i = 0; i < 4; i++) ctx.suppress(`RF-0${i + 1}.RSSI`, true), ctx.suppress(`RF-0${i + 1}.SNR`, true);
      publish(ctx, s);
      return;
    }

    /* ---------- escenarios ---------- */
    s.jam.on = lag(s.jam.on, sc === 'interferencia' && t > 2 ? 1 : 0, 3, dtR);
    s.jam.f = 2450 + Math.sin(t * 0.12) * 22;                 // barrido lento del interferente
    s.jam.p = -118 + s.jam.on * 46;
    s.fade = lag(s.fade, sc === 'lluvia' && t > 2 ? 22 : 0, 8, dtR);   // dB de atenuación
    if (sc === 'caida' && t > 3) s.enlaces[1] = 0;
    else if (sc !== 'caida') { if (s.enlaces[1] === 0 && s.enlaces[3] === 1) s.enlaces[3] = 0; s.enlaces[1] = 1; }
    for (let i = 0; i < 4; i++) s.pot[i] = lag(s.pot[i], ENLACES[i].pot, 1.5, dtR);

    /* ---------- conmutación automática a respaldo ---------- */
    if (s.enlaces[1] === 0 && s.enlaces[3] === 0) {
      s.enlaces[3] = 1;
      ctx.raise('SWO', 2, 'Conmutación automática al enlace de respaldo', 'LNK.STATES');
    }
    if (s.enlaces[1] === 1) ctx.clear('SWO');

    // un enlace en frío no está en falla: se suprimen sus umbrales
    for (let i = 0; i < 4; i++) {
      const fuera = !s.enlaces[i] && i === 3;
      ctx.suppress(`RF-0${i + 1}.RSSI`, fuera);
      ctx.suppress(`RF-0${i + 1}.SNR`, fuera);
    }

    /* ---------- propagación ---------- */
    const clima = 1 + 0.15 * Math.sin(h / 3.1);
    s.piso = lag(s.piso, -104 + s.jam.on * 9 + clima * 0.6, 4, dtR);
    const base = [-62, -58, -67, -91];
    for (let i = 0; i < 4; i++) {
      const atenua = (i === 2 ? s.fade : s.fade * 0.15) + (s.enlaces[i] ? 0 : 45);
      s.rssi[i] = lag(s.rssi[i], base[i] - atenua + (s.pot[i] - ENLACES[i].pot), 2.5, dtR);
    }

    /* ---------- SNR, modulación y BER ---------- */
    const snr = s.rssi.map((r) => r - s.piso - (s.jam.on * 6));
    const mejor = Math.max(snr[0], snr[1], snr[2]);
    s.mod = mejor > 27 ? '256-QAM' : mejor > 21 ? '64-QAM' : mejor > 15 ? '16-QAM' : mejor > 9 ? 'QPSK' : 'BPSK';
    // curva de cascada aproximada: cada 3 dB de SNR baja un orden de magnitud la BER
    s.ber = clamp(10 ** (-1 - Math.max(0, mejor) / 3.1), 1e-12, 0.5);

    /* ---------- tráfico ---------- */
    let demanda = trafico(h);
    if (sc === 'congestion') demanda *= 1.9;
    const capacidad = 420 * (s.enlaces[0] + s.enlaces[1] + s.enlaces[2] * 1.4 + s.enlaces[3] * 0.25) / 3.4;
    s.rx = lag(s.rx, Math.min(demanda, capacidad), 4, dtR);
    s.tx = lag(s.tx, s.rx * 0.63, 4, dtR);
    const uso = clamp((s.rx / Math.max(capacidad, 1)) * 100, 0, 100);
    s.uso = uso;
    s.lat = lag(s.lat, 12 + (uso / 100) ** 3 * 190 + (s.enlaces[3] && !s.enlaces[1] ? 480 : 0), 3, dtR);
    s.jit = lag(s.jit, 2 + (uso / 100) ** 2 * 26, 3, dtR);

    /* ---------- alarmas ---------- */
    if (s.jam.on > 0.5) { ctx.raise('JAM', 1, 'Interferencia de banda ancha detectada', 'SPEC.NOISE'); s.evento = 'Interferencia activa'; }
    else ctx.clear('JAM');
    if (!s.enlaces[1]) { ctx.raise('LNK2', 1, 'Enlace EB-02 ↔ Núcleo caído', 'LNK.STATES'); }
    else ctx.clear('LNK2');
    if (s.fade > 10) { ctx.raise('FADE', 2, 'Desvanecimiento por lluvia en 5,8 GHz', 'RF-03.RSSI'); }
    else ctx.clear('FADE');

    s.evento = s.jam.on > 0.5 ? 'Interferencia activa'
      : !s.enlaces[1] ? 'Enlace caído — respaldo activo'
      : s.fade > 10 ? 'Desvanecimiento por lluvia'
      : uso > 85 ? 'Congestión' : '––';

    s.snr = snr;
    publish(ctx, s);
  },
};

function publish(ctx, s) {
  const snr = s.rssi.map((r) => r - s.piso - (s.jam.on ?? 0) * 6);
  s.snr = snr;
  for (let i = 0; i < 4; i++) {
    ctx.set(`RF-0${i + 1}.RSSI`, s.rssi[i]);
    ctx.set(`RF-0${i + 1}.SNR`, snr[i]);
  }
  ctx.set('RF.BER', s.ber);
  ctx.set('RF.MOD', s.mod ?? '––');
  ctx.set('NET.TX', s.tx);
  ctx.set('NET.RX', s.rx);
  ctx.set('NET.USO', s.uso ?? 0);
  ctx.set('NET.LAT', s.lat);
  ctx.set('NET.JIT', s.jit);
  ctx.set('SPEC.NOISE', s.piso);
  ctx.set('LNK.STATES', s.enlaces.join(''));
  ctx.set('SYS.EVENT', s.evento);
  // modelo espectral: unos 200 bytes en vez de 1024 bins
  ctx.set('SPEC.MODEL', JSON.stringify({
    n: Math.round(s.piso * 10) / 10,
    c: ENLACES.map((e, i) => ({
      f: e.f, b: e.bw,
      p: Math.round((s.rssi[i] + (s.enlaces[i] ? 0 : -30)) * 10) / 10,
    })),
    j: s.jam.on > 0.02 ? { f: Math.round(s.jam.f), b: s.jam.bw, p: Math.round(s.jam.p * 10) / 10 } : null,
  }));
}

export { ENLACES };
