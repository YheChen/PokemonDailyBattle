/**
 * A small typed request/response RPC over `postMessage`, used to run the battle engine (and anything
 * else that is CPU heavy) in a Web Worker.
 *
 * * `serve(endpoint, handlers)` answers calls on one side (the worker).
 * * `connect(endpoint, methods)` returns a typed `Remote` whose methods post a call and resolve with the
 *   handler's return value (or reject with its error) on the other side (the page).
 * * `local(handlers, methods)` returns the same `Remote` without a worker: the same-thread fallback.
 *
 * The RPC knows nothing about battles: a new capability (e.g. a search-based AI that "thinks" for a time
 * budget) is a new handler plus its name in the method list. Calls are answered strictly in the order
 * they arrive, one at a time, so a sequence of calls behaves exactly like the same sequence of direct
 * calls (a `serialize` sent after a `submit` sees the submitted turn). Arguments and results must be
 * structured-cloneable; the local fallback clones them too so both modes behave the same.
 *
 * No `Proxy` on purpose: a proxy answers every property, including `then`, which makes it look like a
 * thenable when awaited. The remote is a plain object built from an explicit method list.
 */

const CHANNEL = 'pdb-rpc';

/** The message port shape shared by `Worker`, the worker's global scope and `MessagePort`. */
export interface RpcEndpoint {
  postMessage(message: unknown): void;
  addEventListener(type: 'message', listener: (event: MessageEvent) => void): void;
  removeEventListener(type: 'message', listener: (event: MessageEvent) => void): void;
  /** `MessagePort`s only deliver to `addEventListener` listeners after `start()`. */
  start?: () => void;
}

/** Any object whose own properties are the callable handlers. */
export type RpcHandlers = object;

/** The method names of a handler object (functions only). */
export type RpcMethod<T> = { [K in keyof T]: T[K] extends (...args: never[]) => unknown ? K : never }[keyof T] & string;

/** Every handler becomes an async function with the same parameters. */
export type Remote<T> = {
  [K in RpcMethod<T>]: T[K] extends (...args: infer A) => infer R ? (...args: A) => Promise<Awaited<R>> : never;
};

interface CallMessage {
  channel: typeof CHANNEL;
  kind: 'call';
  id: number;
  method: string;
  args: unknown[];
}

interface WireError {
  name: string;
  message: string;
  stack?: string;
}

type ReplyMessage =
  | { channel: typeof CHANNEL; kind: 'reply'; id: number; ok: true; value: unknown }
  | { channel: typeof CHANNEL; kind: 'reply'; id: number; ok: false; error: WireError };

/** Rejection reason for calls that can never be answered (the worker died or the connection was closed). */
export class RpcDisconnectedError extends Error {
  constructor(message = 'The engine worker is not available.') {
    super(message);
    this.name = 'RpcDisconnectedError';
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isCall(data: unknown): data is CallMessage {
  return isRecord(data) && data.channel === CHANNEL && data.kind === 'call' && typeof data.id === 'number' && typeof data.method === 'string' && Array.isArray(data.args);
}

function isReply(data: unknown): data is ReplyMessage {
  return isRecord(data) && data.channel === CHANNEL && data.kind === 'reply' && typeof data.id === 'number';
}

function toWireError(err: unknown): WireError {
  if (err instanceof Error) return { name: err.name, message: err.message, stack: err.stack };
  return { name: 'Error', message: typeof err === 'string' ? err : String(err) };
}

function fromWireError(wire: WireError): Error {
  const err = new Error(wire.message);
  err.name = wire.name || 'Error';
  if (wire.stack) err.stack = wire.stack;
  return err;
}

function getHandler(handlers: RpcHandlers, method: string): (...args: unknown[]) => unknown {
  const fn = Object.prototype.hasOwnProperty.call(handlers, method) ? (handlers as Record<string, unknown>)[method] : undefined;
  if (typeof fn !== 'function') throw new Error(`Unknown RPC method: ${method}`);
  return fn as (...args: unknown[]) => unknown;
}

/** Runs tasks one after another; a failed task does not stop the next one. */
function createSerialQueue(): <R>(task: () => R | Promise<R>) => Promise<R> {
  let tail: Promise<unknown> = Promise.resolve();
  return <R>(task: () => R | Promise<R>) => {
    const run = tail.then(task);
    tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };
}

/**
 * Answers calls arriving on `endpoint` with `handlers`, one at a time in arrival order.
 * Returns a function that stops listening.
 */
export function serve(endpoint: RpcEndpoint, handlers: RpcHandlers): () => void {
  const enqueue = createSerialQueue();
  const onMessage = (event: MessageEvent) => {
    const msg: unknown = event.data;
    if (!isCall(msg)) return;
    void enqueue(async () => {
      let reply: ReplyMessage;
      try {
        const value = await getHandler(handlers, msg.method).apply(handlers, msg.args);
        reply = { channel: CHANNEL, kind: 'reply', id: msg.id, ok: true, value };
      } catch (err) {
        reply = { channel: CHANNEL, kind: 'reply', id: msg.id, ok: false, error: toWireError(err) };
      }
      try {
        endpoint.postMessage(reply);
      } catch (err) {
        // The value could not be cloned (DataCloneError): report that instead of leaving the call hanging.
        endpoint.postMessage({ channel: CHANNEL, kind: 'reply', id: msg.id, ok: false, error: toWireError(err) } satisfies ReplyMessage);
      }
    });
  };
  endpoint.addEventListener('message', onMessage);
  endpoint.start?.();
  return () => endpoint.removeEventListener('message', onMessage);
}

/** A typed remote plus control over the underlying connection. */
export interface RpcConnection<T> {
  remote: Remote<T>;
  /** Rejects every pending call with `reason` and ignores later replies. */
  fail(reason: Error): void;
  /** Stops listening; pending and later calls reject with `RpcDisconnectedError`. */
  close(): void;
  /** Number of calls waiting for a reply. */
  readonly pending: number;
}

function buildRemote<T>(methods: readonly RpcMethod<T>[], call: (method: string, args: unknown[]) => Promise<unknown>): Remote<T> {
  const remote: Record<string, (...args: unknown[]) => Promise<unknown>> = {};
  for (const method of methods) remote[method] = (...args: unknown[]) => call(method, args);
  return Object.freeze(remote) as Remote<T>;
}

/** Connects to handlers served on the other side of `endpoint`. `methods` lists the callable names. */
export function connect<T extends RpcHandlers>(endpoint: RpcEndpoint, methods: readonly RpcMethod<T>[]): RpcConnection<T> {
  let nextId = 1;
  let closedWith: Error | null = null;
  const waiting = new Map<number, { resolve: (value: unknown) => void; reject: (reason: Error) => void }>();

  const onMessage = (event: MessageEvent) => {
    const msg: unknown = event.data;
    if (!isReply(msg)) return;
    const entry = waiting.get(msg.id);
    if (!entry) return;
    waiting.delete(msg.id);
    if (msg.ok) entry.resolve(msg.value);
    else entry.reject(fromWireError(msg.error));
  };
  endpoint.addEventListener('message', onMessage);
  endpoint.start?.();

  const fail = (reason: Error) => {
    if (!closedWith) closedWith = reason;
    endpoint.removeEventListener('message', onMessage);
    const entries = [...waiting.values()];
    waiting.clear();
    for (const entry of entries) entry.reject(reason);
  };

  const call = (method: string, args: unknown[]) =>
    new Promise<unknown>((resolve, reject) => {
      if (closedWith) {
        reject(closedWith);
        return;
      }
      const id = nextId++;
      waiting.set(id, { resolve, reject });
      try {
        endpoint.postMessage({ channel: CHANNEL, kind: 'call', id, method, args } satisfies CallMessage);
      } catch (err) {
        waiting.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });

  return {
    remote: buildRemote<T>(methods, call),
    fail,
    close: () => fail(new RpcDisconnectedError('The engine connection was closed.')),
    get pending() {
      return waiting.size;
    },
  };
}

const clone: <V>(value: V) => V = typeof structuredClone === 'function' ? (value) => structuredClone(value) : (value) => value;

/**
 * The same-thread fallback: calls `handlers` directly (asynchronously, one at a time, in call order),
 * cloning arguments and results exactly like `postMessage` would.
 */
export function local<T extends RpcHandlers>(handlers: T, methods: readonly RpcMethod<T>[]): Remote<T> {
  const enqueue = createSerialQueue();
  return buildRemote<T>(methods, (method, args) => {
    let cloned: unknown[];
    try {
      cloned = clone(args);
    } catch (err) {
      return Promise.reject(err instanceof Error ? err : new Error(String(err)));
    }
    return enqueue(async () => clone(await getHandler(handlers, method).apply(handlers, cloned)));
  });
}
