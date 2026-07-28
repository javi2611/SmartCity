// Motor de simulación compartido por los cuatro sistemas.
// Se encarga de: reloj escalado, ruido de medición, evaluación de umbrales con
// histéresis, máquina de alarmas, secuencia de parada de emergencia y armado de tramas.
// Los modelos físicos concretos los aporta cada app en su propio `sim.js`.

import { ST, Q, MODE, evalState, rollup, PROTOCOL_VERSION } from '../protocol/protocol.js';

/** Ruido pseudoaleatorio determinista (mulberry32) para demos repetibles. */
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Filtro de primer orden: acerca `v` a `target` con constante de tiempo tau (s). */
export function lag(v, target, tau, dt) {
  const a = 1 - Math.exp(-dt / Math.max(tau, 1e-6));
  return v + (target - v) * a;
}

export const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

/** Línea de retardo de transporte: lo que entra tarda `delay` segundos en salir. */
export class Delay {
  constructor(seconds, dt, initial = 0) {
    this.n = Math.max(1, Math.round(seconds / dt));
    this.buf = new Array(this.n).fill(initial);
    this.i = 0;
  }
  push(v) {
    const out = this.buf[this.i];
    this.buf[this.i] = v;
    this.i = (this.i + 1) % this.n;
    return out;
  }
}

export class Engine {
  /**
   * @param {object} cfg
   *  sys        identificador del sistema
   *  hz         frecuencia de paso de simulación (por defecto 5)
   *  timeScale  segundos simulados por segundo real (por defecto 24)
   *  seed       semilla determinista
   *  tags       catálogo: { 'TK-101.LVL': {label, u, dec, band:{...}, noise} }
   *  model      { init(ctx), step(ctx, dt), estop(ctx, phase), scenarios:{} }
   */
  constructor(cfg) {
    this.sys = cfg.sys;
    this.hz = cfg.hz ?? 5;
    this.dt = 1 / this.hz;
    this.timeScale = cfg.timeScale ?? 24;
    this.rand = rng(cfg.seed ?? 1337);
    this.catalog = cfg.tags;
    this.model = cfg.model;
    this.mode = MODE.SIM;

    this.seq = 0;
    this.simClock = (cfg.startHour ?? 8) * 3600; // hora simulada del día, en segundos
    this.states = {};   // estado de triage previo por tag (para histéresis)
    this.values = {};   // valores crudos publicados por el modelo
    this.alarms = new Map();
    this.suppressed = new Set();
    this.alarmSeq = 0;
    this.listeners = new Set();

    this.estop = { active: false, phase: 0, t: 0 };
    this.scenario = 'normal';
    this.scenarioT = 0;

    this.ctx = {
      set: (id, v) => { this.values[id] = v; },
      get: (id) => this.values[id],
      rand: this.rand,
      dt: this.dt,
      hourOfDay: () => (this.simClock / 3600) % 24,
      scenario: () => this.scenario,
      scenarioT: () => this.scenarioT,
      estop: () => this.estop,
      raise: (id, prio, msg, tag) => this._raise(id, prio, msg, tag),
      clear: (id) => this._clear(id),
      /** Marca un tag como fuera de servicio: no evalúa umbrales ni genera alarmas. */
      suppress: (id, on = true) => { on ? this.suppressed.add(id) : this.suppressed.delete(id); },
      state: {}, // espacio libre del modelo
    };
    this.model.init(this.ctx);
  }

  onFrame(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => this.tick(), 1000 / this.hz);
  }
  stop() { clearInterval(this.timer); this.timer = null; }

  setScenario(name) {
    this.scenario = name;
    this.scenarioT = 0;
  }

  /** Dispara la parada de emergencia: el modelo ejecuta su propia coreografía. */
  trip(source = 'local') {
    if (this.estop.active) return;
    this.estop = { active: true, phase: 0, t: 0, source };
    this._raise('ESTOP', 1, 'Parada de emergencia activada', null);
  }

  /** Rearme: sistema por sistema, deliberadamente no global. */
  reset() {
    if (!this.estop.active) return;
    this.estop = { active: false, phase: 0, t: 0 };
    this._clear('ESTOP');
    if (this.model.reset) this.model.reset(this.ctx);
  }

  _raise(id, prio, msg, tag) {
    if (this.alarms.has(id)) return;
    this.alarms.set(id, {
      id, prio, msg, tag,
      ts: Date.now(),
      no: `A-${String(++this.alarmSeq).padStart(4, '0')}`,
      acked: false,
      cleared: false,
    });
  }
  /** Ring-back: la alarma se marca normalizada pero permanece hasta reconocerse. */
  _clear(id) {
    const a = this.alarms.get(id);
    if (!a) return;
    a.cleared = true;
    if (a.acked) this.alarms.delete(id);
  }
  ack(id) {
    const done = (a, k) => { a.acked = true; if (a.cleared) this.alarms.delete(k); };
    if (id === '*') { for (const [k, a] of [...this.alarms]) done(a, k); return; }
    for (const [k, a] of [...this.alarms]) if (k === id || a.id === id) done(a, k);
  }

  tick() {
    const dtSim = this.dt * this.timeScale;
    this.simClock = (this.simClock + dtSim) % 86400;
    this.scenarioT += this.dt;

    if (this.estop.active) {
      this.estop.t += this.dt;
      // fases de apagado cada 1,2 s → coreografía visible de ~5 s
      this.estop.phase = Math.min(4, Math.floor(this.estop.t / 1.2));
    }

    this.model.step(this.ctx, dtSim, this.dt);

    // --- ruido de medición y evaluación de umbrales ---
    const tags = {};
    for (const id in this.catalog) {
      const def = this.catalog[id];
      let v = this.values[id];
      if (v == null) continue;

      if (typeof v === 'number') {
        if (def.noise) v += (this.rand() - 0.5) * 2 * def.noise;
        if (def.min != null) v = Math.max(def.min, v);
        if (def.max != null) v = Math.min(def.max, v);
      }

      let s;
      if (this.suppressed.has(id)) { s = ST.OFF; this._clear(`T:${id}`); }
      else if (this.estop.active && def.offWhenTripped !== false) s = ST.OFF;
      else if (typeof v === 'number' && def.band) {
        s = evalState(v, def.band, this.states[id] ?? ST.NORMAL);
        this.states[id] = s;
        this._autoAlarm(id, def, v, s);
      } else s = ST.NORMAL;

      // redondeo que no destruye magnitudes pequeñas (p. ej. una BER de 1e-9)
      const vv = typeof v !== 'number' ? v
        : (v !== 0 && Math.abs(v) < 0.001) ? Number(v.toPrecision(4)) : Math.round(v * 1000) / 1000;
      tags[id] = { v: vv, u: def.u ?? '', q: Q.SIM, s };
    }

    const frame = {
      t: 'frame',
      v: PROTOCOL_VERSION,
      sys: this.sys,
      seq: ++this.seq,
      ts: Date.now(),
      simTime: this.simClock,
      mode: this.mode,
      estop: this.estop.active ? this.estop.phase : -1,
      scenario: this.scenario,
      state: this.estop.active ? ST.TRIP : rollup(tags),
      tags,
      alarms: [...this.alarms.values()].sort((a, b) => (a.cleared - b.cleared) || (a.prio - b.prio) || (b.ts - a.ts)).slice(0, 20),
    };
    for (const fn of this.listeners) fn(frame);
  }

  _autoAlarm(id, def, v, s) {
    const key = `T:${id}`;
    if (s === ST.ALARM) {
      const a = this.alarms.get(key);
      if (a) { a.cleared = false; return; }
      const dir = def.band.hiAlarm != null && v >= def.band.hiAlarm ? 'sobre' : 'bajo';
      const lim = dir === 'sobre' ? def.band.hiAlarm : def.band.loAlarm;
      this._raise(key, def.prio ?? 2, `${def.label} ${dir} ${lim} ${def.u ?? ''}`.trim(), id);
    } else if (s === ST.NORMAL) {
      this._clear(key);
    }
  }

  /** Catálogo publicado al conectar: el HMI se construye contra esto. */
  catalogMessage() {
    const tags = {};
    for (const id in this.catalog) {
      const d = this.catalog[id];
      tags[id] = { label: d.label, u: d.u ?? '', dec: d.dec ?? 1, band: d.band ?? null };
    }
    return { t: 'catalog', sys: this.sys, v: PROTOCOL_VERSION, tags, scenarios: Object.keys(this.model.scenarios ?? {}) };
  }
}

export { ST, Q, MODE };
