// Almacenamiento y distribución de gas.
// Esferas de GLP + tanque criogénico de GNL, estación de regulación y medición,
// red en tres niveles de presión, odorización, antorcha y sistema ESD.

import { lag, clamp } from '../../packages/sim-core/engine.js';

export const tags = {
  'TK-S01.LVL': { label: 'Esfera 01', u: '%', dec: 1, band: { loAlarm: 15, loWarn: 30 }, prio: 2, min: 0, noise: 0.06 },
  'TK-S02.LVL': { label: 'Esfera 02', u: '%', dec: 1, band: { loAlarm: 15, loWarn: 30 }, prio: 2, min: 0, noise: 0.06 },
  'TK-S03.LVL': { label: 'Esfera 03', u: '%', dec: 1, band: { loAlarm: 15, loWarn: 30 }, prio: 2, min: 0, noise: 0.06 },
  'TK-GNL.LVL': { label: 'Tanque GNL', u: '%', dec: 1, band: { loAlarm: 12, loWarn: 25 }, prio: 2, min: 0, noise: 0.04 },
  'TK-GNL.TEMP': { label: 'Temperatura GNL', u: '°C', dec: 1, band: { hiWarn: -158, hiAlarm: -155 }, prio: 2, noise: 0.05 },
  'SYS.AUTON': { label: 'Autonomía de inventario', u: 'días', dec: 1, band: { loWarn: 2, loAlarm: 1 }, prio: 2, min: 0 },
  'SYS.TON':   { label: 'Inventario total', u: 't', dec: 0, min: 0 },

  'PT-201.PV': { label: 'Presión alta', u: 'bar', dec: 2, band: { loAlarm: 18, loWarn: 21, hiWarn: 28, hiAlarm: 30 }, prio: 1, min: 0, noise: 0.03 },
  'PT-202.PV': { label: 'Presión media', u: 'bar', dec: 2, band: { loAlarm: 2.6, loWarn: 3.2, hiWarn: 4.8, hiAlarm: 5.4 }, prio: 1, min: 0, noise: 0.012 },
  'PT-203.PV': { label: 'Presión baja', u: 'mbar', dec: 0, band: { loAlarm: 17, loWarn: 19, hiWarn: 26, hiAlarm: 30 }, prio: 1, min: 0, noise: 0.12 },

  'FIT-210.PV': { label: 'Caudal de distribución', u: 'Nm³/h', dec: 0, min: 0, noise: 40 },
  'FQI-210.TOT': { label: 'Consumo acumulado del día', u: 'Nm³', dec: 0, min: 0 },
  'AIT-220.LEL': { label: 'Detección de gas', u: '% LEL', dec: 1, band: { hiWarn: 10, hiAlarm: 20 }, prio: 1, min: 0, noise: 0.06 },
  'AIT-230.ODOR': { label: 'Odorizante', u: 'mg/m³', dec: 1, band: { loAlarm: 8, loWarn: 12 }, prio: 2, min: 0, noise: 0.1 },

  'MV.STATES': { label: 'Válvulas', u: '' },
  'FLARE.ST':  { label: 'Antorcha', u: '' },
  'SYS.EVENT': { label: 'Evento', u: '' },
};

/** Demanda residencial: doble peak, mañana y noche. */
function demanda(h) {
  const g = (c, w, a) => a * Math.exp(-((h - c) ** 2) / (2 * w * w));
  return 3200 + g(8, 1.4, 5200) + g(20.5, 1.8, 6800) + g(13, 1.6, 2400);
}

export const model = {
  scenarios: {
    normal: 'Operación normal',
    fuga: 'Fuga con escalada de %LEL',
    sobrepresion: 'Sobrepresión y apertura de PSV',
    inventario: 'Inventario bajo por corte de suministro',
    frio: 'Ola de frío: demanda extrema',
  },

  init(ctx) {
    const s = ctx.state;
    s.esferas = [78, 71, 82];
    s.gnl = 64; s.gnlT = -161.8;
    s.pAlta = 25.2; s.pMedia = 4.0; s.pBaja = 22;
    s.q = 6000; s.tot = 0;
    s.lel = 0.4; s.odor = 16;
    s.mv = [1, 1];             // MV-110 bloqueo principal, MV-120 red baja
    s.flare = 0;               // 0..1 intensidad
    s.evento = '––';
    s.reponer = true;
  },
  reset(ctx) {
    const s = ctx.state;
    s.mv = [1, 1]; s.flare = 0; s.lel = 0.4; s.reponer = true;
    s.pAlta = 25; s.pMedia = 4.0; s.pBaja = 22; s.iMedia = 0; s.q = 4000;
  },

  step(ctx, dt, dtR) {
    const s = ctx.state;
    const h = ctx.hourOfDay();
    const sc = ctx.scenario();
    const es = ctx.estop();

    /* ---------- ESD: coreografía de apagado ---------- */
    if (es.active) {
      s.evento = 'ESD — parada de emergencia';
      if (es.phase >= 0) s.mv[0] = 0;                       // cierre de bloqueo principal
      if (es.phase >= 1) s.flare = lag(s.flare, 1, 1.2, dtR);  // despresurización a antorcha
      if (es.phase >= 2) { s.pAlta = lag(s.pAlta, 0, 3.5, dtR); s.pMedia = lag(s.pMedia, 0, 3, dtR); }
      if (es.phase >= 3) { s.mv[1] = 0; s.pBaja = lag(s.pBaja, 0, 3, dtR); s.q = lag(s.q, 0, 2.5, dtR); }
      if (es.phase >= 4) s.flare = lag(s.flare, 0, 2.5, dtR);
      s.lel = lag(s.lel, 0.2, 6, dtR);
      publish(ctx, s);
      return;
    }

    /* ---------- escenarios ---------- */
    const t = ctx.scenarioT();
    if (sc === 'fuga' && t > 2) s.lel = lag(s.lel, 28 * Math.min(1, (t - 2) / 40), 8, dtR);
    else s.lel = lag(s.lel, 0.4, 12, dtR);
    if (sc === 'inventario') s.reponer = false; else s.reponer = true;

    /* ---------- demanda ---------- */
    let dem = demanda(h);
    if (sc === 'frio') dem *= 1.5;
    if (s.lel > 20) dem *= 0.4;                 // corte parcial por detección de gas
    s.q = lag(s.q, s.mv[1] ? dem : 0, 20, dtR);

    /* ---------- inventario ---------- */
    const consumoT = (s.q * 0.00078 * dt) / 3600;    // t consumidas en el paso
    let restante = consumoT;
    for (let i = 0; i < 3 && restante > 0; i++) {
      const cap = 135;                                // t por esfera al 100 %
      const disp = (s.esferas[i] / 100) * cap;
      const usa = Math.min(disp, restante);
      s.esferas[i] -= (usa / cap) * 100;
      restante -= usa;
    }
    if (s.reponer) {
      // reposición nocturna por gasoducto: repone el consumo del día entre las 22 y las 6
      const rep = (h < 6 || h > 22) ? 0.00070 : 0.00005;   // % por segundo simulado
      for (let i = 0; i < 3; i++) s.esferas[i] = clamp(s.esferas[i] + rep * dt, 0, 100);
    }
    s.gnl = clamp(s.gnl - 0.0000055 * dt + (s.reponer ? 0.0000048 * dt : 0), 0, 100);
    s.gnlT = lag(s.gnlT, -162 + (100 - s.gnl) * 0.008, 900, dt);

    /* ---------- presiones: regulador PI en la ERM ---------- */
    const inv = (s.esferas[0] + s.esferas[1] + s.esferas[2]) / 3;
    const pAltaObj = s.mv[0] ? clamp(20 + inv * 0.075, 12, 29) : 0;
    s.pAlta = lag(s.pAlta, sc === 'sobrepresion' && t > 3 && t < 30 ? 31.5 : pAltaObj, 12, dtR);

    const caida = (s.q / 12000) ** 2 * 1.5;          // pérdida de carga cuadrática
    const errM = 4.0 - s.pMedia;
    s.iMedia = clamp((s.iMedia ?? 0) + errM * 0.25 * dtR, -1.5, 1.5);
    s.pMedia = lag(s.pMedia, clamp(s.pAlta > 5 ? 4.0 + s.iMedia - caida : 0, 0, 6), 6, dtR);
    s.pBaja = lag(s.pBaja, clamp(s.pMedia > 1 ? 22 - caida * 3.5 : 0, 0, 34), 8, dtR);

    /* ---------- PSV por sobrepresión ---------- */
    if (s.pAlta > 30) {
      s.flare = lag(s.flare, 1, 1.5, dtR);
      ctx.raise('PSV', 1, 'PSV-201 abierta por sobrepresión', 'PT-201.PV');
    } else {
      s.flare = lag(s.flare, s.lel > 20 ? 0.6 : 0, 4, dtR);
      ctx.clear('PSV');
    }

    /* ---------- odorización y seguridad ---------- */
    s.odor = lag(s.odor, s.q > 500 ? 16 : 9, 120, dt);
    if (s.lel > 20) {
      ctx.raise('LEL', 1, 'Detección de gas sobre 20 % LEL — corte parcial', 'AIT-220.LEL');
      s.evento = 'Fuga detectada';
    } else { ctx.clear('LEL'); }
    if (!s.mv[0]) ctx.raise('MV110', 2, 'Válvula de bloqueo MV-110 cerrada', 'MV.STATES');
    else ctx.clear('MV110');

    s.evento = s.lel > 20 ? 'Fuga detectada'
      : s.pAlta > 30 ? 'Sobrepresión — PSV abierta'
      : inv < 30 ? 'Inventario bajo'
      : sc === 'frio' ? 'Demanda extrema por frío' : '––';

    const nuevoDia = h < 0.02;
    s.tot = nuevoDia ? 0 : s.tot + (s.q * dt) / 3600;
    publish(ctx, s);
  },
};

function publish(ctx, s) {
  const inv = (s.esferas[0] + s.esferas[1] + s.esferas[2]) / 3;
  const ton = (inv / 100) * 405;
  ctx.set('TK-S01.LVL', s.esferas[0]);
  ctx.set('TK-S02.LVL', s.esferas[1]);
  ctx.set('TK-S03.LVL', s.esferas[2]);
  ctx.set('TK-GNL.LVL', s.gnl);
  ctx.set('TK-GNL.TEMP', s.gnlT);
  ctx.set('SYS.TON', ton);
  ctx.set('SYS.AUTON', ton / Math.max(s.q * 0.00078 * 24, 0.1));
  ctx.set('PT-201.PV', s.pAlta);
  ctx.set('PT-202.PV', s.pMedia);
  ctx.set('PT-203.PV', s.pBaja);
  ctx.set('FIT-210.PV', s.q);
  ctx.set('FQI-210.TOT', s.tot);
  ctx.set('AIT-220.LEL', s.lel);
  ctx.set('AIT-230.ODOR', s.odor);
  ctx.set('MV.STATES', s.mv.join(''));
  ctx.set('FLARE.ST', s.flare.toFixed(2));
  ctx.set('SYS.EVENT', s.evento);
}
