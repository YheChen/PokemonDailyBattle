/**
 * Engine worker entry: answers `EngineApi` calls (battle sessions, opponent AI, team generation) off the
 * main thread. Created by `getEngine()` in client.ts with
 * `new Worker(new URL('./engine.worker.ts', import.meta.url), { type: 'module' })`.
 */
import { createEngineApi } from './api';
import { serve, type RpcEndpoint } from './rpc';

serve(globalThis as unknown as RpcEndpoint, createEngineApi());
