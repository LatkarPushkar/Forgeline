import { resolve } from 'node:path';

// console/api/src -> factory root is three levels up.
export const FACTORY_ROOT = resolve(process.env.FACTORY_ROOT ?? resolve(import.meta.dirname, '../../..'));
export const OUTPUT_DIR = resolve(FACTORY_ROOT, 'output');
export const DATA_DIR = resolve(process.env.FACTORY_CONSOLE_DATA ?? resolve(import.meta.dirname, '../.data'));
export const WEB_DIST = resolve(import.meta.dirname, '../../web/dist/web/browser');

export const PORT = Number(process.env.FACTORY_CONSOLE_PORT ?? 4310);
export const MAX_ACTIVE_RUNS = Number(process.env.FACTORY_CONSOLE_MAX_RUNS ?? 2);

export const PROJECT_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/i;

// The slash command every run is sent through. Only overridden to smoke-test the console itself.
export const RUN_COMMAND = process.env.FACTORY_CONSOLE_COMMAND ?? '/factory';
