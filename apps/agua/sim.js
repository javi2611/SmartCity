// Planta de agua potable — Las Vizcachas, Puente Alto.
// Aducción desde Embalse El Yeso / Laguna Negra hacia el Gran Santiago.
// Modelo con inercia y retardo de transporte: una perturbación de turbiedad
// tarda ~90 s simulados en llegar a la salida. Eso es lo que hace que el
// sinóptico se sienta un proceso y no cuatro widgets independientes.

import { lag, clamp, Delay } from '../../packages/sim-core/engine.js';

const V_TANQUE = 22000;      // m3 por estanque de regulación
const N_FILTROS = 6;

export const tags = {
  'EMB-YESO.LVL': { label: 'Embalse El Yeso', u: '%', dec: 1, band: { loAlarm: 20, loWarn: 35 }, noise: 0.02 },
  'FIT-301.PV':   { label: 'Caudal de entrada', u: 'L/s', dec: 0, band: { loWarn: 2200, loAlarm: 1500 }, noise: 8, min: 0 },
  'FIT-302.PV':   { label: 'Caudal de salida', u: 'L/s', dec: 0, noise: 8, min: 0 },
  'SYS.DEMAND':   { label: 'Demanda de red', u: 'L/s', dec: 0, noise: 6, min: 0 },
  'SYS.PERD':     { label: 'Agua no facturada', u: '%', dec: 1, band: { hiWarn: 9, hiAlarm: 13 }, min: 0, noise: 0.05 },

  'AIT-410.NTU':  { label: 'Turbiedad cruda', u: 'NTU', dec: 0, band: { hiWarn: 500, hiAlarm: 1500 }, prio: 2, noise: 1.5, min: 0 },
  'AIT-402.NTU':  { label: 'Turbiedad de salida', u: 'NTU', dec: 2, band: { hiWarn: 1.0, hiAlarm: 2.0 }, prio: 1, noise: 0.015, min: 0 },
  'AIT-401.CL2':  { label: 'Cloro libre residual', u: 'mg/L', dec: 2, band: { loAlarm: 0.2, loWarn: 0.5, hiWarn: 1.8, hiAlarm: 2.0 }, prio: 1, noise: 0.012, min: 0 },
  'AIT-403.PH':   { label: 'pH', u: '', dec: 2, band: { loAlarm: 6.5, loWarn: 6.8, hiWarn: 8.0, hiAlarm: 8.5 }, prio: 2, noise: 0.008 },
  'DOS-501.RATE': { label: 'Dosis de coagulante', u: 'mg/L', dec: 1, noise: 0.15, min: 0 },
  'DOS-502.RATE': { label: 'Dosis de cloro', u: 'mg/L', dec: 2, noise: 0.008, min: 0 },

  'TK-101.LVL': { label: 'Estanque 101', u: '%', dec: 1, band: { loAlarm: 35, loWarn: 60 }, prio: 1, noise: 0.05 },
  'TK-102.LVL': { label: 'Estanque 102', u: '%', dec: 1, band: { loAlarm: 35, loWarn: 60 }, prio: 1, noise: 0.05 },
  'TK-103.LVL': { label: 'Estanque 103', u: '%', dec: 1, band: { loAlarm: 35, loWarn: 60 }, prio: 1, noise: 0.05 },
  'SYS.RESERVA': { label: 'Autonomía de reserva', u: 'h', dec: 1, band: { loWarn: 3.5, loAlarm: 2 } },

  'FLT.SERV':   { label: 'Filtros en servicio', u: '', dec: 0 },
  'FLT.STATES': { label: 'Estado de filtros', u: '' },
  'PLANT.ETAPA': { label: 'Etapa en proceso', u: '' },
};

/** Curva de demanda del Gran Santiago: peak matinal y peak vespertino. */
function demanda(h) {
  const g = (c, w, a) => a * Math.exp(-((h - c) ** 2) / (2 * w * w));
  return 2600 + g(8.5, 1.6, 1500) + g(20.5, 2.0, 1800) + g(13.5, 2.2, 700);
}

export const model = {
  scenarios: {
    normal: 'Operación normal',
    turbiedad: 'Evento de turbiedad extrema (deshielo)',
    cloro: 'Falla de bomba dosificadora de cloro',
    demanda: 'Peak de demanda estival',
    retrolavado: 'Retrolavado simultáneo de dos filtros',
  },

  init(ctx) {
    const s = ctx.state;
    s.qIn = 3400;              // L/s aducción
    s.qOut = 3200;
    s.ntuCruda = 14;
    s.ntuSalida = 0.35;
    s.ph = 7.4;
    s.cl2 = 1.05;
    s.doseCoag = 18;
    s.doseCl2 = 1.15;
    s.embalse = 62;
    s.embDias = 0;
    s.demFilt = 3000;
    s.perdidas = 5.8;
    s.tanks = [78, 71, 82];
    s.filtros = Array.from({ length: N_FILTROS }, (_, i) => ({
      colmat: 0.15 + i * 0.08, estado: 'servicio', t: 0,
    }));
    s.delayNtu = new Delay(90, 4.8, 0.35);   // retardo de transporte planta→salida
    s.delayCl2 = new Delay(60, 4.8, 1.05);
    s.cl2Bomba = true;
    s.etapa = 'Sedimentación';
  },

  reset(ctx) {
    const s = ctx.state;
    s.cl2Bomba = true;
    s.qIn = 3200; s.qOut = 3100; s.doseCoag = 18; s.doseCl2 = 1.15; s.cl2 = 1.05;
  },

  step(ctx, dt) {
    const s = ctx.state;
    const h = ctx.hourOfDay();
    const sc = ctx.scenario();
    const es = ctx.estop();

    /* ---------- escenarios ---------- */
    let ntuObjetivo = 12 + 6 * Math.sin(h / 3.8);
    if (sc === 'turbiedad') {
      const t = Math.min(ctx.scenarioT() / 90, 1);   // evento de 90 s reales
      ntuObjetivo = 12 + 2400 * Math.sin(t * Math.PI) ** 2;
    }
    if (sc === 'cloro' && ctx.scenarioT() > 4) s.cl2Bomba = false;
    if (sc !== 'cloro') s.cl2Bomba = true;
    if (sc === 'retrolavado' && ctx.scenarioT() < 1) {
      s.filtros[1].estado = 'retrolavado'; s.filtros[1].t = 0;
      s.filtros[4].estado = 'retrolavado'; s.filtros[4].t = 0;
    }

    /* ---------- parada de emergencia: coreografía ---------- */
    if (es.active) {
      // fase 0 dosificación · 1 aducción · 2 flujo interno · 3 salida
      s.doseCoag = lag(s.doseCoag, 0, 4, dt);
      s.doseCl2 = lag(s.doseCl2, 0, 4, dt);
      if (es.phase >= 1) s.qIn = lag(s.qIn, 0, 12, dt);
      if (es.phase >= 3) s.qOut = lag(s.qOut, 0, 15, dt);
      s.cl2 = lag(s.cl2, 0, 30, dt);
      s.etapa = 'Detenido';
      publish(ctx, s);
      return;
    }

    /* ---------- captación y aducción ---------- */
    s.embDias += dt / 86400;
    s.embalse = clamp(62 + 8 * Math.sin(s.embDias / 58) - s.embDias * 0.05, 5, 100);
    s.ntuCruda = lag(s.ntuCruda, ntuObjetivo, 45, dt);

    /* ---------- filtros: colmatación y retrolavado ---------- */
    let enServicio = 0;
    for (const f of s.filtros) {
      if (f.estado === 'retrolavado') {
        f.t += dt;
        if (f.t > 900) { f.estado = 'servicio'; f.colmat = 0.05; }   // 15 min simulados
      } else {
        f.colmat += (dt / 36000) * (1 + s.ntuCruda / 200);
        if (f.colmat > 0.9) { f.estado = 'retrolavado'; f.t = 0; }
        enServicio++;
      }
    }
    const capacidad = (enServicio / N_FILTROS) * 4200;

    /* ---------- demanda y balance ---------- */
    let dem = demanda(h);
    if (sc === 'demanda') dem *= 1.45;
    // La planta produce un caudal suave y los estanques absorben la curva diaria.
    // Ese desacople es lo que hace que los niveles se muevan de verdad.
    s.demFilt = lag(s.demFilt, dem, 28800, dt);   // producción casi plana: 8 h de constante
    const nivelMedio = (s.tanks[0] + s.tanks[1] + s.tanks[2]) / 3;
    const trim = clamp((74 - nivelMedio) * 22, -700, 700);
    const objetivoIn = clamp(s.demFilt + trim, 600, capacidad);
    s.qIn = lag(s.qIn, objetivoIn, 400, dt);
    s.qOut = lag(s.qOut, dem, 45, dt);

    /* ---------- estanques de regulación ---------- */
    const qInT = s.qIn / 3, qOutT = s.qOut / 3;
    for (let i = 0; i < 3; i++) {
      const dV = (qInT - qOutT) * dt / 1000;                 // m3
      s.tanks[i] = clamp(s.tanks[i] + (dV / V_TANQUE) * 100, 0, 100);
    }

    /* ---------- tratamiento químico ---------- */
    s.doseCoag = lag(s.doseCoag, clamp(8 + s.ntuCruda * 0.035, 8, 95), 60, dt);
    const eficiencia = clamp(0.985 + 0.012 * (s.doseCoag / (s.ntuCruda * 0.04 + 10)), 0.9, 0.9995);
    const ntuPlanta = clamp(s.ntuCruda * (1 - eficiencia) * (N_FILTROS / Math.max(1, enServicio)), 0.05, 60);
    s.ntuSalida = lag(s.ntuSalida, s.delayNtu.push(ntuPlanta), 20, dt);

    s.doseCl2 = s.cl2Bomba ? lag(s.doseCl2, 1.15 + s.ntuSalida * 0.08, 40, dt) : lag(s.doseCl2, 0, 25, dt);
    const cl2Planta = s.doseCl2 * 0.92;
    s.cl2 = lag(s.cl2, s.delayCl2.push(cl2Planta) * Math.exp(-0.0000045 * dt * 60), 25, dt);
    s.ph = lag(s.ph, 7.45 - s.doseCoag * 0.006, 120, dt);

    // agua no facturada: pérdidas de red, KPI lento e independiente del buffer
    s.perdidas = lag(s.perdidas, 5.6 + 1.6 * Math.sin(s.embDias * 2.1) + (sc === 'demanda' ? 5 : 0), 4000, dt);

    s.etapa = enServicio < N_FILTROS ? 'Retrolavado de filtro' :
      s.ntuCruda > 500 ? 'Coagulación reforzada' : 'Sedimentación';

    /* ---------- alarmas de proceso propias ---------- */
    if (!s.cl2Bomba) ctx.raise('DOS502', 1, 'Bomba dosificadora de cloro detenida', 'DOS-502');
    else ctx.clear('DOS502');
    if (enServicio <= 4) ctx.raise('FLT', 2, `Solo ${enServicio} filtros en servicio`, 'FLT');
    else ctx.clear('FLT');

    publish(ctx, s);
  },
};

function publish(ctx, s) {
  const enServicio = s.filtros.filter((f) => f.estado === 'servicio').length;
  const reservaM3 = (s.tanks.reduce((a, b) => a + b, 0) / 300) * V_TANQUE * 3;
  ctx.set('EMB-YESO.LVL', s.embalse);
  ctx.set('FIT-301.PV', s.qIn);
  ctx.set('FIT-302.PV', s.qOut);
  ctx.set('SYS.DEMAND', s.qOut);
  ctx.set('SYS.PERD', s.perdidas);
  ctx.set('AIT-410.NTU', s.ntuCruda);
  ctx.set('AIT-402.NTU', s.ntuSalida);
  ctx.set('AIT-401.CL2', s.cl2);
  ctx.set('AIT-403.PH', s.ph);
  ctx.set('DOS-501.RATE', s.doseCoag);
  ctx.set('DOS-502.RATE', s.doseCl2);
  ctx.set('TK-101.LVL', s.tanks[0]);
  ctx.set('TK-102.LVL', s.tanks[1]);
  ctx.set('TK-103.LVL', s.tanks[2]);
  ctx.set('SYS.RESERVA', reservaM3 / Math.max(s.qOut * 3.6, 1));
  ctx.set('FLT.SERV', enServicio);
  ctx.set('FLT.STATES', s.filtros.map((f) => (f.estado === 'servicio' ? (f.colmat > 0.7 ? 'C' : 'S') : 'R')).join(''));
  ctx.set('PLANT.ETAPA', s.etapa);
}
