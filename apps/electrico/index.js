import path from 'node:path';
import { Engine } from '../../packages/sim-core/engine.js';
import { startServer, dirOf } from '../../packages/server-core/server.js';
import { tags, model } from './sim.js';

const here = dirOf(import.meta.url);
const engine = new Engine({
  sys: 'electrico',
  hz: Number(process.env.SIM_RATE_HZ ?? 5),
  timeScale: Number(process.env.TIME_SCALE ?? 24),
  startHour: 17.5,
  seed: 2205,
  tags,
  model,
});

startServer({
  engine,
  appDir: path.join(here, 'public'),
  uiDir: path.join(here, '../../packages/ui'),
  port: Number(process.env.PORT ?? 8080),
  busUrl: process.env.BUS_URL ?? null,
});
