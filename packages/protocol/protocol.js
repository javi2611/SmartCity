// Protocolo común a los cuatro sistemas. Compartido por servidor y navegador.
// Un solo archivo, sin dependencias, importable desde Node y desde el browser.

export const PROTOCOL_VERSION = 1;

/** Estado de triage de un tag o del sistema completo. */
export const ST = {
  NORMAL: 'normal',
  WARN: 'warn',
  ALARM: 'alarm',
  TRIP: 'trip',
  OFF: 'off',
};

/** Calidad del dato. El HMI debe representar visualmente todo lo que no sea GOOD. */
export const Q = {
  GOOD: 'good',   // sensor real, dato fresco
  SIM: 'sim',     // valor simulado
  STALE: 'stale', // sin actualizar dentro del timeout
  BAD: 'bad',     // sensor caído o fuera de rango físico
};

/** Modo de operación del sistema. Siempre visible en pantalla. */
export const MODE = { SIM: 'sim', MIXED: 'mixed', LIVE: 'live' };

export const SEVERITY = { [ST.NORMAL]: 0, [ST.WARN]: 1, [ST.ALARM]: 2, [ST.TRIP]: 3, [ST.OFF]: 0 };

/**
 * Evalúa un valor contra su banda operativa con histéresis.
 * Bandas: [loAlarm, loWarn ... hiWarn, hiAlarm]. Todas opcionales.
 * `prev` es el estado anterior; la histéresis solo aplica para volver a NORMAL.
 */
export function evalState(value, band = {}, prev = ST.NORMAL) {
  const { loAlarm, loWarn, hiWarn, hiAlarm } = band;
  const span = (hiAlarm ?? hiWarn ?? 100) - (loAlarm ?? loWarn ?? 0);
  const h = Math.abs(span) * (band.hyst ?? 0.02); // 2 % del rango por defecto

  const worse = prev === ST.WARN || prev === ST.ALARM;
  const relax = worse ? h : 0; // para salir de un estado hay que cruzar de vuelta + histéresis

  if (hiAlarm != null && value >= hiAlarm - (prev === ST.ALARM ? h : 0)) return ST.ALARM;
  if (loAlarm != null && value <= loAlarm + (prev === ST.ALARM ? h : 0)) return ST.ALARM;
  if (hiWarn != null && value >= hiWarn - relax) return ST.WARN;
  if (loWarn != null && value <= loWarn + relax) return ST.WARN;
  return ST.NORMAL;
}

/** Estado global de un conjunto de tags: gana el peor. */
export function rollup(tags) {
  let worst = ST.NORMAL;
  for (const k in tags) {
    const s = tags[k].s;
    if (SEVERITY[s] > SEVERITY[worst]) worst = s;
  }
  return worst;
}

/** Formato de números con separador decimal chileno y cifras significativas fijas. */
export function fmt(v, dec = 1) {
  if (v == null || Number.isNaN(v)) return '––';
  return v.toFixed(dec).replace('.', ',');
}

/** Identificación de los cuatro sistemas. Fuente única de nombres y acentos. */
export const SYSTEMS = {
  electrico: { name: 'Generación y distribución', short: 'ELÉCTRICO', accent: '#E9A13B', port: 8081 },
  gas:       { name: 'Almacenamiento y distribución', short: 'GAS', accent: '#4F9BE8', port: 8082 },
  agua:      { name: 'Las Vizcachas · Puente Alto', short: 'AGUA POTABLE', accent: '#38C7D9', port: 8083 },
  telecom:   { name: 'Emisión y recepción RF', short: 'TELECOM', accent: '#A98BF0', port: 8084 },
};
