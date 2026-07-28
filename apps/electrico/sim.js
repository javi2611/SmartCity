// Generación y distribución eléctrica.
// Balance carga-generación con inercia y regulación primaria por estatismo.
// Chile opera a 50 Hz; la banda normal de operación es 49,8–50,2 Hz.

import { lag, clamp } from '../../packages/sim-core/engine.js';

const H = 5.5;        // constante de inercia equivalente [s]
const S_BASE = 100;   // potencia base [MVA]
const DROOP = 0.05;   // estatismo del gobernador (5 %)

export const tags = {
  'SYS.FREQ':  { label: 'Frecuencia de red', u: 'Hz', dec: 3, band: { loAlarm: 49.5, loWarn: 49.8, hiWarn: 50.2, hiAlarm: 50.5 }, prio: 1, noise: 0.004 },
  'SYS.GEN':   { label: 'Generación total', u: 'MW', dec: 1, min: 0, noise: 0.12 },
  'SYS.LOAD':  { label: 'Demanda', u: 'MW', dec: 1, min: 0, noise: 0.1 },
  'SYS.RESERVE': { label: 'Reserva rotante', u: 'MW', dec: 1, band: { loWarn: 8, loAlarm: 3 }, prio: 2, min: 0 },
  'SYS.PF':    { label: 'Factor de potencia', u: '', dec: 3, band: { loWarn: 0.93, loAlarm: 0.88 }, noise: 0.002 },

  'GEN-H01.P': { label: 'Central hidro', u: 'MW', dec: 1, min: 0, noise: 0.15 },
  'GEN-S01.P': { label: 'Planta solar', u: 'MW', dec: 1, min: 0, noise: 0.08 },
  'GEN-T01.P': { label: 'Turbina a gas', u: 'MW', dec: 1, min: 0, noise: 0.1 },

  'BUS-220.V': { label: 'Barra 220 kV', u: 'kV', dec: 1, band: { loAlarm: 209, loWarn: 213.4, hiWarn: 226.6, hiAlarm: 231 }, prio: 2, noise: 0.15 },
  'BUS-138.V': { label: 'Barra 13,8 kV', u: 'kV', dec: 2, band: { loAlarm: 13.1, loWarn: 13.4, hiWarn: 14.2, hiAlarm: 14.5 }, prio: 2, noise: 0.012 },
  'LN-220.LOAD': { label: 'Carga de línea 220', u: '%', dec: 1, band: { hiWarn: 80, hiAlarm: 95 }, prio: 1, min: 0, noise: 0.2 },
  'LN-220.I':  { label: 'Corriente de línea', u: 'A', dec: 0, min: 0, noise: 1.2 },
  'TR-01.LOAD': { label: 'Carga del transformador', u: '%', dec: 1, band: { hiWarn: 85, hiAlarm: 100 }, prio: 2, min: 0, noise: 0.2 },

  'FDR-1.P': { label: 'Alimentador 1', u: 'MW', dec: 1, min: 0, noise: 0.05 },
  'FDR-2.P': { label: 'Alimentador 2', u: 'MW', dec: 1, min: 0, noise: 0.05 },
  'FDR-3.P': { label: 'Alimentador 3', u: 'MW', dec: 1, min: 0, noise: 0.05 },
  'CB.STATES': { label: 'Interruptores', u: '' },
  'SYS.EVENT': { label: 'Evento', u: '' },
};

/** Curva de demanda: valle nocturno y peak vespertino marcado. */
function demanda(h) {
  const g = (c, w, a) => a * Math.exp(-((h - c) ** 2) / (2 * w * w));
  return 42 + g(9, 2.2, 14) + g(20.3, 1.9, 26) + g(14, 3, 8);
}

export const model = {
  scenarios: {
    normal: 'Operación normal',
    perdida: 'Salida intempestiva de la turbina a gas',
    nube: 'Nube sobre la planta solar',
    sobrecarga: 'Sobrecarga del alimentador 2',
    edac: 'Subfrecuencia con actuación de EDAC',
  },

  init(ctx) {
    const s = ctx.state;
    s.f = 50.0; s.agc = 32;
    s.hidro = 32; s.solar = 0; s.termica = 14;
    s.load = 52; s.loadShed = 0;
    s.v220 = 220.5; s.v138 = 13.8;
    s.cb = [1, 1, 1, 1];         // 3 alimentadores + interruptor principal
    s.termOn = true; s.evento = '––';
    s.fdr = [0, 0, 0];
    s.pf = 0.965;
    s.nube = 0;
  },
  // El rearme restituye el punto de operación previo al disparo. La maqueta no
  // simula una partida en negro: interesa volver a régimen en pocos segundos.
  reset(ctx) {
    const s = ctx.state;
    s.cb = [1, 1, 1, 1]; s.termOn = true; s.loadShed = 0;
    // se rearma contra la demanda que hay en ese momento del día, no contra un valor fijo
    const dem = demanda(ctx.hourOfDay());
    s.termica = 14; s.solar = 0;
    s.hidro = clamp(dem - s.termica, 0, 55); s.agc = s.hidro;
    s.f = 50; s.v220 = 220; s.v138 = 13.8; s.load = dem;
  },

  // dt = segundos simulados (perfil diario) · dtR = segundos reales (dinámica de red).
  // Separar las dos escalas es lo que mantiene estable el lazo de frecuencia:
  // la inercia de un sistema eléctrico se mide en segundos, no en horas comprimidas.
  step(ctx, dt, dtR) {
    const s = ctx.state;
    const h = ctx.hourOfDay();
    const sc = ctx.scenario();
    const es = ctx.estop();

    /* ---------- escenarios ---------- */
    if (sc === 'perdida' && ctx.scenarioT() > 3) s.termOn = false; else if (sc !== 'perdida') s.termOn = true;
    s.nube = lag(s.nube, sc === 'nube' && ctx.scenarioT() > 2 ? 0.85 : 0, 4, dtR);

    /* ---------- parada de emergencia ---------- */
    if (es.active) {
      s.evento = 'Parada de emergencia';
      s.hidro = lag(s.hidro, 0, 1.6, dtR);
      s.termica = lag(s.termica, 0, 1.2, dtR);
      s.solar = lag(s.solar, 0, 0.8, dtR);
      if (es.phase >= 1) s.cb[0] = 0;
      if (es.phase >= 2) s.cb[1] = 0;
      if (es.phase >= 2) s.cb[2] = 0;
      if (es.phase >= 3) s.cb[3] = 0;
      s.f = lag(s.f, 0, 2.0, dtR);
      s.v220 = lag(s.v220, 0, 1.6, dtR);
      s.v138 = lag(s.v138, 0, 1.6, dtR);
      s.load = lag(s.load, 0, 1.2, dtR);
      s.fdr = s.fdr.map((p) => lag(p, 0, 1.2, dtR));
      publish(ctx, s);
      return;
    }

    /* ---------- generación ---------- */
    // solar: campana diurna, atenuada por nubosidad
    const solarMax = 12 * Math.exp(-((h - 13.4) ** 2) / (2 * 3.1 ** 2));
    s.solar = lag(s.solar, Math.max(0, solarMax * (1 - s.nube)), 6, dtR);
    s.termica = lag(s.termica, s.termOn ? 14 : 0, s.termOn ? 20 : 3, dtR);

    /* ---------- demanda ---------- */
    let demBase = demanda(h);
    if (sc === 'sobrecarga') demBase += 12;
    const conectados = s.cb[0] + s.cb[1] + s.cb[2];
    const demConectada = (demBase * conectados) / 3 - s.loadShed;
    s.load = lag(s.load, Math.max(0, s.cb[3] ? demConectada : 0), 8, dtR);

    /* ---------- regulación primaria y frecuencia ---------- */
    // el desbalance mueve la frecuencia contra la inercia del sistema
    const gen = s.hidro + s.solar + s.termica;
    const dP = gen - s.load;
    s.f += (dP / (2 * H * S_BASE)) * 50 * dtR;          // ecuación de oscilación
    const err = 50 - s.f;
    s.agc = clamp((s.agc ?? s.hidro) + err * 1.4 * dtR, 0, 55);   // regulación secundaria
    const primaria = clamp((err / 50) * (1 / DROOP) * S_BASE * 0.22, -18, 18);
    s.hidro = clamp(lag(s.hidro, clamp(s.agc + primaria, 0, 55), 3.2, dtR), 0, 55);
    s.f = clamp(s.f, 45, 55);

    /* ---------- EDAC: desconexión automática de carga por subfrecuencia ---------- */
    if (s.f < 49.2 && s.loadShed < 24) {
      s.loadShed += 8;
      ctx.raise('EDAC', 1, `EDAC: desconexión de ${s.loadShed} MW por subfrecuencia`, 'SYS.FREQ');
      s.evento = 'EDAC actuado';
    }
    if (s.f > 49.85 && s.loadShed > 0) { s.loadShed = Math.max(0, s.loadShed - 0.25 * dtR); }
    if (s.loadShed <= 0.01) { ctx.clear('EDAC'); if (s.evento === 'EDAC actuado') s.evento = '––'; }

    /* ---------- tensiones y alimentadores ---------- */
    const carga = s.load / 78;
    s.v220 = lag(s.v220, 222 - carga * 8 + (s.f - 50) * 1.5, 6, dtR);
    s.v138 = lag(s.v138, 13.95 - carga * 0.5, 6, dtR);
    s.pf = lag(s.pf, 0.975 - carga * 0.05, 12, dtR);
    const rep = [0.36, 0.34, 0.30];
    for (let i = 0; i < 3; i++) s.fdr[i] = lag(s.fdr[i], s.cb[i] ? s.load * rep[i] : 0, 3, dtR);

    if (!s.termOn) ctx.raise('GEN-T01', 1, 'Turbina a gas fuera de servicio', 'GEN-T01.P');
    else ctx.clear('GEN-T01');

    s.evento = !s.termOn ? 'Generador fuera de servicio'
      : s.nube > 0.4 ? 'Rampa solar por nubosidad'
      : s.loadShed > 0 ? 'EDAC actuado' : '––';

    publish(ctx, s);
  },
};

function publish(ctx, s) {
  const gen = s.hidro + s.solar + s.termica;
  const cargaLinea = (gen / 78) * 100;
  ctx.set('SYS.FREQ', s.f);
  ctx.set('SYS.GEN', gen);
  ctx.set('SYS.LOAD', s.load);
  ctx.set('SYS.RESERVE', Math.max(0, 55 - s.hidro) + (s.termOn ? 4 : 0));
  ctx.set('SYS.PF', s.pf);
  ctx.set('GEN-H01.P', s.hidro);
  ctx.set('GEN-S01.P', s.solar);
  ctx.set('GEN-T01.P', s.termica);
  ctx.set('BUS-220.V', s.v220);
  ctx.set('BUS-138.V', s.v138);
  ctx.set('LN-220.LOAD', cargaLinea);
  ctx.set('LN-220.I', (gen * 1e6) / (Math.max(s.v220, 1) * 1e3 * 1.732) || 0);
  ctx.set('TR-01.LOAD', (gen / 90) * 100);
  ctx.set('FDR-1.P', s.fdr[0]);
  ctx.set('FDR-2.P', s.fdr[1]);
  ctx.set('FDR-3.P', s.fdr[2]);
  ctx.set('CB.STATES', s.cb.join(''));
  ctx.set('SYS.EVENT', s.evento);
}
