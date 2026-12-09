import { LIMITS } from "../generated/contract.js";
import {
  type GraytowerOptions,
  type KeyState,
  type Logger,
  type Platform,
  type ResolvedConfig,
  resolveConfig,
} from "./config.js";
import { AuthError, GraytowerError, NetworkError, ValidationError } from "./errors.js";
import {
  type AttributionData,
  type EventStatus,
  type IdentifyConflictCode,
  interpret,
  type OperationStatus,
  type Outcome,
  parseAttribution,
  parseBatch,
  parseSingle,
} from "./outcome.js";
import {
  type Clock,
  type FetchLike,
  postJson,
  sleep,
  systemClock,
  unrefTimer,
} from "./transport.js";
import { createEventId } from "./uuid.js";
import {
  type BuiltOperation,
  buildEvent,
  buildIdentify,
  buildPaymentAttribution,
  type EventParams,
  type Operation,
  operationLabel,
} from "./validate.js";

declare const __SDK_VERSION__: string;

/** This package's version. */
export const SDK_VERSION: string = __SDK_VERSION__;

const PATHS = {
  event: "/api/v1/events",
  batch: "/api/v1/events/batch",
  identify: "/api/v1/identify",
  attribution: "/api/v1/payments/attribution",
} as const;

/** Waits between direct attempts (`send()`, `payments.attribute()`). */
const DIRECT_DELAYS_MS = [250, 500, 1000];
/** A direct call honours `Retry-After` only below this; longer waits throw, so the job runner waits. */
const DIRECT_MAX_RETRY_AFTER_MS = 2000;
const QUEUED_BASE_DELAY_MS = 500;
const QUEUED_MAX_DELAY_MS = 60_000;
const ERROR_LOG_INTERVAL_MS = 5 * 60_000;
const DEFAULT_SHUTDOWN_TIMEOUT_MS = 5000;
/** `{"operations":[` + `]}` */
const BATCH_WRAPPER_BYTES = 18;

/** Event names mapped to their params. Use `never` for events without params. */
// biome-ignore lint/suspicious/noExplicitAny: `never` and specific param types must fit.
export type EventMap = Record<string, any>;

export type ParamsOption<P> = [P] extends [never]
  ? { params?: undefined }
  : // biome-ignore lint/complexity/noBannedTypes: `{}` tests whether every param is optional.
    {} extends P
    ? { params?: P }
    : { params: P };

/**
 * Reserved event names you can send, with their fixed params. `free_trial` is a synonym of
 * `trial_started`: a trial that began without a card. Trials with a card come from Stripe.
 */
export interface LifecycleEvents {
  trial_started: { plan?: string | undefined };
  free_trial: { plan?: string | undefined };
}

/** Your event names, and the lifecycle names. */
export type EventName<Events extends EventMap> = (keyof Events & string) | keyof LifecycleEvents;

/** The params of an event: fixed for the lifecycle names, from your `EventMap` otherwise. */
export type ParamsOf<Events extends EventMap, Name> = Name extends keyof LifecycleEvents
  ? LifecycleEvents[Name]
  : Events[Name & keyof Events];

/**
 * Options for `track()` and `send()`: an `anonymousId`, a `userId`, or both. (On a cookieless
 * website both are ignored and may be left out.)
 */
export type EventOptions<P = EventParams> = (
  | {
      /** The visitor's `_gt_id` cookie value, so the event joins their journey. Don't invent one. */
      anonymousId: string;
      /** Your own user ID, as sent to `identify()`. With `anonymousId`, it also links the two. */
      userId?: string | undefined;
    }
  | {
      anonymousId?: undefined;
      /**
       * Your own stable, opaque user ID, as sent to `identify()`: for jobs and webhooks with no
       * visitor cookie in hand. The event joins the user's journey once they're identified.
       */
      userId: string;
    }
) & {
  /** A UUIDv7. Generated when left out. Pass your own (see `createEventId()`) to dedupe retries of your own job. */
  eventId?: string | undefined;
  /** When the event happened. Default: the time inside the `eventId`. Within the last 24 hours. */
  occurredAt?: Date | string | undefined;
} & ParamsOption<P>;

/** The answer to `send()`, `identify(input, { send: true })`, and `signup(input, { send: true })`. */
export type SendResult =
  | {
      /** `duplicate` is a success too: Graytower already had this `eventId`. `disabled`: the client is a no-op. */
      status: EventStatus | "disabled";
      eventId: string;
      requestId: string | undefined;
    }
  | {
      /**
       * The visitor and user couldn't be linked, for good: don't retry. It isn't an error, and
       * an event is still stored. See `IdentifyConflictCode`.
       */
      status: "conflict";
      code: IdentifyConflictCode;
      eventId: string;
      requestId: string | undefined;
    };

export interface PaymentAttributionInput {
  /** A PaymentIntent (`pi_…`). Send this or `checkoutSessionId`. */
  paymentIntentId?: string | undefined;
  /** A completed Checkout Session (`cs_…`). Send this or `paymentIntentId`. */
  checkoutSessionId?: string | undefined;
  /** The visitor's `_gt_id` cookie value. Not available on cookieless websites. */
  visitorId?: string | undefined;
  /** Your own immutable user ID, at most 256 characters. */
  userId?: string | undefined;
}

/** The answer to `payments.attribute()`. */
export type AttributionResult =
  | ({ status: "attributed"; requestId: string | undefined } & AttributionData)
  | { status: "disabled" };

export interface IdentifyInput {
  /** The visitor's `_gt_id` cookie value (see `getVisitorId()`). Identify isn't available on cookieless websites. */
  anonymousId: string;
  /** Your own stable, opaque user ID, at most 256 characters: a database key, never an email. Send this, `email`, or both. */
  userId?: string | undefined;
  /** The user's email, as a second identity claim. Send this, `userId`, or both. */
  email?: string | undefined;
  /** A UUIDv7. Generated when left out. Pass your own (see `createEventId()`) to dedupe retries of your own job. */
  eventId?: string | undefined;
  /** When the user was identified. Default: the time inside the `eventId`. Within the last 24 hours. */
  occurredAt?: Date | string | undefined;
}

/** What `signup()` takes: the same as `identify()`. */
export type SignupInput = IdentifyInput;

/** Options for `identify()` and `signup()`. */
export interface IdentifyOptions {
  /** Send it now and resolve with the API's answer, instead of queueing it with `track()` events. */
  send?: boolean | undefined;
}

/** The answer to `identify(input, { send: true })` and `signup(input, { send: true })`. */
export type IdentifyResult = SendResult;

export interface ClientStats {
  /** Events and identify calls waiting in the queue, including a batch being sent. */
  queued: number;
  /** Queued events and identify calls the API accepted (or already had), conflicts included. */
  deliveredEvents: number;
  /** Queued events and identify calls the API rejected as invalid. */
  rejectedEvents: number;
  /** Queued events and identify calls dropped without delivery: queue full, retry budget spent, quota, or shutdown. */
  droppedEvents: number;
  /**
   * Identity link conflicts: queued `identify()` calls, `signup()` calls, and events with both
   * `anonymousId` and `userId` that the API answered with `conflict`. They're delivered (and
   * an event is stored), but the visitor and user weren't linked. See `IdentifyConflictCode`.
   */
  identifyConflicts: number;
}

export interface FlushOptions {
  /** Stop waiting after this long. Unsent events stay queued. Default: the client's `timeoutMs`. */
  timeoutMs?: number;
}

export interface ShutdownOptions {
  /** How long shutdown() keeps trying to send what is queued. Default 5000 ms. */
  timeoutMs?: number;
}

interface QueueItem {
  event: BuiltOperation<Operation>;
  enqueuedAt: number;
}

const consoleLogger: Logger = {
  debug: (message, ...meta) => console.debug(message, ...meta),
  warn: (message, ...meta) => console.warn(message, ...meta),
  error: (message, ...meta) => console.error(message, ...meta),
};

/**
 * The client shared by every entry point. Use `Graytower` from `@graytower/node`.
 */
export class GraytowerClient<Events extends EventMap = Record<string, EventParams>> {
  /**
   * Type-only, never set: carries the client's event map, so the framework middleware can infer
   * it from `Graytower<Events>`.
   */
  declare readonly "~events"?: Events;

  /** Payment attribution. Always sent directly, never queued. */
  readonly payments: {
    /**
     * Links a Stripe payment to the visitor or user who made it. Resolves once Graytower has
     * recorded it; rejects with a `GraytowerError` subclass when it wasn't.
     */
    attribute(input: PaymentAttributionInput): Promise<AttributionResult>;
  };

  readonly #config: ResolvedConfig;
  readonly #logger: Logger;
  readonly #debug: boolean;
  readonly #onError: ((error: GraytowerError) => void) | undefined;
  readonly #fetch: FetchLike;
  readonly #clock: Clock;
  readonly #random: () => number;
  readonly #ctx: GraytowerOptions["ctx"];
  readonly #userAgent: string;
  readonly #redirect: "error" | "manual";

  #queue: QueueItem[] = [];
  #inFlight: QueueItem[] = [];
  #worker: Promise<void> | undefined;
  #intervalTimer: unknown;
  #microtaskScheduled = false;
  #pausedUntil = 0;
  #attempt = 0;
  #lastError: GraytowerError | undefined;
  /** Aborted by `shutdown()` to cut backoff waits short. */
  #wake = new AbortController();
  /** Aborted when `shutdown()` runs out of time, to stop a request in flight or a wait. */
  #stop = new AbortController();
  /** Set by `shutdown()`: retries continue only while they fit before this time. */
  #shutdownDeadline: number | undefined;
  #terminated = false;
  #closed = false;
  #shutdown: Promise<void> | undefined;

  #delivered = 0;
  #rejected = 0;
  #dropped = 0;
  #conflicts = 0;
  #warned = new Set<string>();
  #lastLogged = new Map<string, number>();

  constructor(options: GraytowerOptions | undefined, platform: Platform) {
    const opts = options ?? {};
    this.#logger = opts.logger ?? consoleLogger;
    this.#debug = opts.debug === true;
    this.#onError = typeof opts.onError === "function" ? opts.onError : undefined;
    this.#clock = opts.clock ?? systemClock;
    this.#random = opts.random ?? Math.random;
    this.#ctx = opts.ctx;
    this.#fetch = opts.fetch ?? ((input, init) => globalThis.fetch(input, init));
    this.#redirect = platform.runtime.name === "workerd" ? "manual" : "error";
    this.#userAgent = `graytower-node/${SDK_VERSION} (${platform.runtime.name}/${platform.runtime.version}; api/v1)`;

    let config: ResolvedConfig;
    try {
      config = resolveConfig(opts, platform);
    } catch (cause) {
      // resolveConfig doesn't throw for bad input; this only guards against the unexpected.
      config = resolveConfig({ disabled: true }, platform);
      config.configError = new ValidationError("Invalid Graytower options.", {
        code: "invalid_config",
        cause,
      });
    }
    this.#config = config;

    this.payments = { attribute: (input) => this.#attribute(input) };

    if (config.disabled) return;
    if (config.configError) {
      this.#logger.error(`[graytower] ${config.configError.message} Events won't be sent.`);
      this.#report(config.configError, false);
      return;
    }
    if (config.eventsKey.kind === "missing") {
      this.#logger.warn(
        "[graytower] No API key: set GRAYTOWER_SERVER_EVENT_KEY or pass apiKey. Events won't be sent.",
      );
    } else if (config.eventsKey.kind === "invalid") {
      this.#logger.error(`[graytower] ${config.eventsKey.error.message} Events won't be sent.`);
      this.#report(config.eventsKey.error, false);
    }
    if (config.paymentsKey.kind === "invalid") {
      this.#logger.error(
        `[graytower] ${config.paymentsKey.error.message} payments.attribute() will reject.`,
      );
      this.#report(config.paymentsKey.error, false);
    }
    this.#log(
      `ready: ${this.#userAgent}, ${config.immediate ? "immediate" : "batched"} mode, ${config.baseUrl}`,
    );
  }

  /**
   * Queues an event and returns at once. It's sent in the background, in a batch, with retries.
   * Never throws: problems go to `onError`.
   */
  track<Name extends EventName<Events>>(
    name: Name,
    options: EventOptions<ParamsOf<Events, Name>>,
  ): void {
    try {
      if (this.#closed) {
        this.#warnOnce("track-after-shutdown", "[graytower] track() after shutdown() is ignored.");
        return;
      }
      if (!this.#eventsActive()) return;
      const built = buildEvent(name, options, this.#clock.now());
      if (!built.ok) {
        this.#report(built.error);
        return;
      }
      this.#log(`queued ${operationLabel(built.event.op)} ${built.event.op.eventId}`);
      this.#enqueue({ event: built.event, enqueuedAt: this.#clock.now() });
    } catch (cause) {
      this.#report(
        new ValidationError("track() couldn't read its arguments.", {
          code: "invalid_payload",
          cause,
        }),
      );
    }
  }

  /**
   * Sends one event now and resolves with the API's answer. Rejects with a `GraytowerError`
   * subclass when the event wasn't stored, after up to 3 attempts within about 5 seconds.
   * Use it inside a job that retries on failure, and pass the same `eventId` on every retry.
   */
  async send<Name extends EventName<Events>>(
    name: Name,
    options: EventOptions<ParamsOf<Events, Name>>,
  ): Promise<SendResult> {
    this.#throwIfClosed();
    const config = this.#config;
    if (config.disabled || config.eventsKey.kind === "missing") {
      const eventId = (options as { eventId?: unknown } | undefined)?.eventId;
      return {
        status: "disabled",
        eventId: typeof eventId === "string" ? eventId : createEventId(this.#clock.now()),
        requestId: undefined,
      };
    }
    if (config.configError) throw config.configError;
    if (config.eventsKey.kind === "invalid") throw config.eventsKey.error;

    let built: ReturnType<typeof buildEvent>;
    try {
      built = buildEvent(name, options, this.#clock.now());
    } catch (cause) {
      throw new ValidationError("send() couldn't read its arguments.", {
        code: "invalid_payload",
        cause,
      });
    }
    if (!built.ok) throw built.error;
    const { op, json } = built.event;
    const outcome = await this.#direct(
      PATHS.event,
      config.eventsKey.key,
      json,
      [op.eventId],
      202,
      parseSingle(op.eventId),
    );
    return this.#answer(op, outcome.data, outcome.requestId);
  }

  /**
   * Links a visitor (`anonymousId`, the `_gt_id` cookie) to your user, after sign-in.
   *
   * By default it's queued with `track()` events and sent in the same ordered batch, so it
   * never arrives after the events queued behind it. It returns at once and never throws:
   * problems go to `onError`, and conflicts are counted in `stats().identifyConflicts`.
   *
   * With `{ send: true }` it's sent now and resolves with the API's answer, including a
   * `conflict` and its code. It rejects with a `GraytowerError` subclass when the call wasn't
   * stored, like `send()`.
   */
  identify(
    input: IdentifyInput,
    options: IdentifyOptions & { send: true },
  ): Promise<IdentifyResult>;
  identify(input: IdentifyInput, options?: IdentifyOptions & { send?: false | undefined }): void;
  identify(input: IdentifyInput, options?: IdentifyOptions): Promise<IdentifyResult> | undefined;
  identify(input: IdentifyInput, options?: IdentifyOptions): Promise<IdentifyResult> | undefined {
    return this.#link("identify", input, options);
  }

  /**
   * Records a completed sign-up: it links the visitor to your user exactly as `identify()`
   * does, and counts as the person's signup. A person signs up once, so a second signup for the
   * same person (from the browser or the server, in either order) still links but isn't
   * counted again. Queued by default; `{ send: true }` sends it now, as with `identify()`.
   */
  signup(input: SignupInput, options: IdentifyOptions & { send: true }): Promise<IdentifyResult>;
  signup(input: SignupInput, options?: IdentifyOptions & { send?: false | undefined }): void;
  signup(input: SignupInput, options?: IdentifyOptions): Promise<IdentifyResult> | undefined;
  signup(input: SignupInput, options?: IdentifyOptions): Promise<IdentifyResult> | undefined {
    return this.#link("signup", input, options);
  }

  #link(
    method: "identify" | "signup",
    input: IdentifyInput,
    options: IdentifyOptions | undefined,
  ): Promise<IdentifyResult> | undefined {
    let direct = false;
    try {
      direct = options?.send === true;
    } catch {
      // A throwing getter on options: queue it.
    }
    if (direct) return this.#sendLink(method, input);
    this.#queueLink(method, input);
    return undefined;
  }

  #queueLink(method: "identify" | "signup", input: IdentifyInput): void {
    try {
      if (this.#closed) {
        this.#warnOnce(
          `${method}-after-shutdown`,
          `[graytower] ${method}() after shutdown() is ignored.`,
        );
        return;
      }
      if (!this.#eventsActive()) return;
      const built = buildIdentify(input, this.#clock.now(), method === "signup");
      if (!built.ok) {
        this.#report(built.error);
        return;
      }
      this.#log(`queued ${method} ${built.operation.op.eventId}`);
      this.#enqueue({ event: built.operation, enqueuedAt: this.#clock.now() });
    } catch (cause) {
      this.#report(
        new ValidationError(`${method}() couldn't read its arguments.`, {
          code: "invalid_payload",
          cause,
        }),
      );
    }
  }

  async #sendLink(method: "identify" | "signup", input: IdentifyInput): Promise<IdentifyResult> {
    this.#throwIfClosed();
    const config = this.#config;
    if (config.disabled || config.eventsKey.kind === "missing") {
      let eventId: unknown;
      try {
        eventId = (input as { eventId?: unknown } | undefined)?.eventId;
      } catch {
        eventId = undefined;
      }
      return {
        status: "disabled",
        eventId: typeof eventId === "string" ? eventId : createEventId(this.#clock.now()),
        requestId: undefined,
      };
    }
    if (config.configError) throw config.configError;
    if (config.eventsKey.kind === "invalid") throw config.eventsKey.error;

    let built: ReturnType<typeof buildIdentify>;
    try {
      built = buildIdentify(input, this.#clock.now(), method === "signup");
    } catch (cause) {
      throw new ValidationError(`${method}() couldn't read its arguments.`, {
        code: "invalid_payload",
        cause,
      });
    }
    if (!built.ok) throw built.error;
    const { op, json } = built.operation;
    const outcome = await this.#direct(
      method === "signup" ? PATHS.event : PATHS.identify,
      config.eventsKey.key,
      json,
      [op.eventId],
      202,
      parseSingle(op.eventId),
    );
    return this.#answer(op, outcome.data, outcome.requestId);
  }

  #answer(op: Operation, answer: OperationStatus, requestId: string | undefined): SendResult {
    this.#log(
      `sent ${operationLabel(op)} ${op.eventId}: ${answer.status}${answer.status === "conflict" ? ` (${answer.code})` : ""} (${requestId ?? "-"})`,
    );
    return { ...answer, eventId: op.eventId, requestId };
  }

  /**
   * Sends everything queued, and resolves when the queue is empty or `timeoutMs` has passed.
   * Events that couldn't be sent yet stay queued and keep being retried.
   * In serverless functions, call it (or register it with `waitUntil`) before returning.
   */
  async flush(options: FlushOptions = {}): Promise<void> {
    if (!this.#eventsActive() || this.#terminated) return;
    const timeoutMs = options.timeoutMs ?? this.#config.timeoutMs;
    const deadline = this.#clock.now() + timeoutMs;
    let timer: unknown;
    const timedOut = new Promise<"timeout">((resolve) => {
      timer = this.#clock.setTimeout(() => resolve("timeout"), timeoutMs);
    });
    try {
      while (this.#queue.length > 0 || this.#worker) {
        const worker = this.#worker ?? this.#startWorker();
        if (!worker) break;
        if ((await Promise.race([worker, timedOut])) === "timeout") break;
        if (this.#clock.now() >= deadline) break;
      }
    } finally {
      this.#clock.clearTimeout(timer);
    }
  }

  /**
   * Sends everything queued, cutting any backoff wait short and retrying only while a retry fits
   * in `timeoutMs`, then stops all timers. Events still unsent
   * after `timeoutMs` are reported through `onError`. Safe to call more than once.
   * Wire it to SIGTERM on long-running servers: `process.on("SIGTERM", () => graytower.shutdown())`.
   */
  shutdown(options: ShutdownOptions = {}): Promise<void> {
    this.#shutdown ??= this.#runShutdown(options.timeoutMs ?? DEFAULT_SHUTDOWN_TIMEOUT_MS);
    return this.#shutdown;
  }

  /** Counters for monitoring. The queue lives in memory: a crash loses what's queued. */
  stats(): ClientStats {
    return {
      queued: this.#queue.length + this.#inFlight.length,
      deliveredEvents: this.#delivered,
      rejectedEvents: this.#rejected,
      droppedEvents: this.#dropped,
      identifyConflicts: this.#conflicts,
    };
  }

  // Queue -------------------------------------------------------------------------------------

  #eventsActive(): boolean {
    const c = this.#config;
    return !c.disabled && !c.configError && c.eventsKey.kind === "ok";
  }

  #enqueue(item: QueueItem): void {
    this.#queue.push(item);
    this.#trimQueue();
    this.#schedule();
  }

  #trimQueue(): void {
    const excess = this.#queue.length - this.#config.maxQueueSize;
    if (excess <= 0) return;
    const dropped = this.#queue.splice(0, excess);
    this.#dropped += dropped.length;
    this.#report(
      new GraytowerError(
        `The queue is full (maxQueueSize ${this.#config.maxQueueSize}), so the ${dropped.length} oldest events were dropped.`,
        { code: "queue_overflow", eventIds: dropped.map((i) => i.event.op.eventId) },
      ),
    );
  }

  #schedule(): void {
    if (this.#worker || this.#terminated) return;
    if (this.#queue.length >= this.#config.flushAt) {
      this.#startWorker();
    } else if (this.#config.immediate) {
      if (this.#microtaskScheduled) return;
      this.#microtaskScheduled = true;
      queueMicrotask(() => {
        this.#microtaskScheduled = false;
        this.#startWorker();
      });
    } else if (this.#intervalTimer === undefined) {
      this.#intervalTimer = this.#clock.setTimeout(() => {
        this.#intervalTimer = undefined;
        this.#startWorker();
      }, this.#config.flushIntervalMs);
      unrefTimer(this.#intervalTimer);
    }
  }

  #startWorker(): Promise<void> | undefined {
    if (this.#worker) return this.#worker;
    if (this.#queue.length === 0 || this.#terminated) return undefined;
    if (this.#intervalTimer !== undefined) {
      this.#clock.clearTimeout(this.#intervalTimer);
      this.#intervalTimer = undefined;
    }
    const worker = this.#work()
      .catch((cause) => {
        this.#report(
          new GraytowerError("Unexpected error while sending events.", {
            code: "internal_sdk_error",
            cause,
          }),
        );
      })
      .finally(() => {
        this.#worker = undefined;
        if (this.#queue.length > 0 && !this.#closed) this.#schedule();
      });
    this.#worker = worker;
    if (this.#ctx) {
      try {
        this.#ctx.waitUntil(worker);
      } catch {
        // The request may already be over; the worker still runs as long as the runtime allows.
      }
    }
    return worker;
  }

  /** Sends batches until the queue is empty, waiting out backoff and quota pauses. */
  async #work(): Promise<void> {
    while (this.#queue.length > 0 && !this.#terminated && !this.#stop.signal.aborted) {
      const now = this.#clock.now();
      if (now < this.#pausedUntil) {
        const deadline = this.#shutdownDeadline;
        // During shutdown, wait only when the retry can still happen before the deadline.
        if (deadline !== undefined && this.#pausedUntil >= deadline) break;
        this.#dropExpired(this.#pausedUntil);
        if (this.#queue.length === 0) break;
        await sleep(this.#clock, this.#pausedUntil - now, {
          signal: deadline === undefined ? this.#wake.signal : this.#stop.signal,
          // A background wait never keeps the process alive; a wait inside shutdown() does.
          unref: deadline === undefined,
        });
        continue;
      }
      const batch = this.#takeBatch();
      this.#inFlight = batch;
      const ids = batch.map((i) => i.event.op.eventId);
      const body = `{"operations":[${batch.map((i) => i.event.json).join(",")}]}`;
      const result = await postJson({
        url: this.#config.baseUrl + PATHS.batch,
        apiKey: (this.#config.eventsKey as Extract<KeyState, { kind: "ok" }>).key,
        body,
        userAgent: this.#userAgent,
        timeoutMs: this.#config.timeoutMs,
        fetch: this.#fetch,
        clock: this.#clock,
        signal: this.#stop.signal,
        redirect: this.#redirect,
      });
      this.#inFlight = [];
      const outcome = interpret(result, 202, ids, parseBatch(ids));
      this.#handleBatch(outcome, batch);
    }
  }

  #takeBatch(): QueueItem[] {
    let bytes = BATCH_WRAPPER_BYTES;
    let count = 0;
    for (const item of this.#queue) {
      const next = bytes + item.event.bytes + (count > 0 ? 1 : 0);
      if (count >= LIMITS.batchOperations || (count > 0 && next > LIMITS.batchBodyBytes)) break;
      bytes = next;
      count++;
    }
    return this.#queue.splice(0, count);
  }

  #handleBatch(outcome: Outcome<ReturnType<ReturnType<typeof parseBatch>>>, batch: QueueItem[]) {
    if (this.#terminated) return; // shutdown() already reported these as unsent.
    const count = batch.length;
    switch (outcome.kind) {
      case "ok": {
        const results = outcome.data ?? [];
        let accepted = 0;
        results.forEach((result, index) => {
          if (result.status === "rejected") {
            this.#rejected++;
            this.#report(result.error);
            return;
          }
          accepted++;
          if (result.status === "conflict") {
            this.#conflicts++;
            const op = batch[index]?.event.op;
            if (op) this.#warnConflict(result.code, op);
          }
        });
        this.#delivered += accepted;
        this.#attempt = 0;
        this.#pausedUntil = 0;
        this.#lastError = undefined;
        this.#log(
          `batch of ${count}: ${accepted} delivered, ${count - accepted} rejected (${outcome.requestId ?? "-"})`,
        );
        return;
      }
      case "permanent": {
        this.#dropped += count;
        this.#log(`batch of ${count} failed: ${outcome.error.code}, not retrying`);
        this.#report(outcome.error);
        return;
      }
      case "quota": {
        this.#queue.unshift(...batch);
        this.#lastError = outcome.error;
        this.#pausedUntil = this.#clock.now() + outcome.waitMs;
        this.#log(`quota_exceeded: pausing for ${Math.round(outcome.waitMs / 1000)}s`);
        this.#dropExpired(this.#pausedUntil);
        this.#trimQueue();
        return;
      }
      case "retry": {
        this.#queue.unshift(...batch);
        this.#lastError = outcome.error;
        this.#attempt++;
        const cap = Math.min(QUEUED_MAX_DELAY_MS, QUEUED_BASE_DELAY_MS * 2 ** (this.#attempt - 1));
        const delay = Math.max(this.#random() * cap, outcome.retryAfterMs ?? 0);
        this.#pausedUntil = this.#clock.now() + delay;
        this.#log(
          `batch of ${count} failed: ${outcome.error.code} (${outcome.error.requestId ?? "-"}), retry ${this.#attempt} in ${Math.round(delay)}ms`,
        );
        this.#dropExpired(this.#pausedUntil);
        this.#trimQueue();
        return;
      }
    }
  }

  /** Drops queued events that would still be waiting when their retry budget runs out. */
  #dropExpired(resumeAt: number): void {
    const budget = this.#config.maxQueuedRetryMs;
    const kept: QueueItem[] = [];
    const expired: QueueItem[] = [];
    for (const item of this.#queue) {
      (item.enqueuedAt + budget < resumeAt ? expired : kept).push(item);
    }
    if (expired.length === 0) return;
    this.#queue = kept;
    this.#dropped += expired.length;
    const last = this.#lastError;
    const minutes = Math.round(budget / 60_000);
    const reason = last ? `${last.code}: ${last.message}` : "the API was unavailable";
    this.#report(
      new GraytowerError(
        last?.code === "quota_exceeded"
          ? `Dropped ${expired.length} events: the workspace's event quota is exceeded for longer than the ${minutes}-minute retry budget. ${reason}`
          : `Dropped ${expired.length} events after retrying for ${minutes} minutes. Last error: ${reason}`,
        {
          code: last?.code ?? "network_error",
          retryable: false,
          requestId: last?.requestId,
          status: last?.status,
          eventIds: expired.map((i) => i.event.op.eventId),
        },
      ),
    );
  }

  async #runShutdown(timeoutMs: number): Promise<void> {
    this.#closed = true;
    if (this.#intervalTimer !== undefined) {
      this.#clock.clearTimeout(this.#intervalTimer);
      this.#intervalTimer = undefined;
    }
    if (this.#eventsActive() && (this.#queue.length > 0 || this.#worker)) {
      // Cut any backoff wait short and try at once; then retry only while it fits in timeoutMs.
      this.#shutdownDeadline = this.#clock.now() + timeoutMs;
      this.#pausedUntil = 0;
      this.#wake.abort();
      let timer: unknown;
      const timedOut = new Promise<"timeout">((resolve) => {
        timer = this.#clock.setTimeout(() => resolve("timeout"), timeoutMs);
      });
      try {
        while (this.#queue.length > 0 || this.#worker) {
          const worker = this.#worker ?? this.#startWorker();
          if (!worker) break;
          if ((await Promise.race([worker, timedOut])) === "timeout") {
            this.#stop.abort();
            break;
          }
          if (this.#queue.length > 0 && !this.#worker) {
            // The next retry wouldn't fit before the deadline: stop here.
            break;
          }
        }
      } finally {
        this.#clock.clearTimeout(timer);
      }
    }
    this.#terminated = true;
    const unsent = [...this.#inFlight, ...this.#queue];
    this.#queue = [];
    this.#inFlight = [];
    if (unsent.length > 0) {
      this.#dropped += unsent.length;
      this.#report(
        new GraytowerError(
          `shutdown() ended with ${unsent.length} events unsent.${this.#lastError ? ` Last error: ${this.#lastError.code}.` : ""}`,
          {
            code: "shutdown_unsent",
            retryable: false,
            eventIds: unsent.map((i) => i.event.op.eventId),
          },
        ),
      );
    }
    this.#log("shut down");
  }

  // Direct sends ------------------------------------------------------------------------------

  async #attribute(input: PaymentAttributionInput): Promise<AttributionResult> {
    this.#throwIfClosed();
    const config = this.#config;
    if (config.disabled) return { status: "disabled" };
    if (config.configError) throw config.configError;
    if (config.paymentsKey.kind === "missing") {
      throw new AuthError(
        "No Stripe attribution key: set GRAYTOWER_STRIPE_ATTRIBUTION_KEY or pass paymentsApiKey. Create one in Website → Settings → Developer → Server API keys.",
        { code: "missing_api_key" },
      );
    }
    if (config.paymentsKey.kind === "invalid") throw config.paymentsKey.error;
    let built: ReturnType<typeof buildPaymentAttribution>;
    try {
      built = buildPaymentAttribution(input);
    } catch (cause) {
      throw new ValidationError("payments.attribute() couldn't read its arguments.", {
        code: "invalid_payload",
        cause,
      });
    }
    if (!built.ok) throw built.error;
    const outcome = await this.#direct(
      PATHS.attribution,
      config.paymentsKey.key,
      JSON.stringify(built.body),
      [],
      200,
      parseAttribution,
    );
    this.#log(
      `attributed ${outcome.data.paymentIntentId}: updated ${outcome.data.updated}, ingested ${outcome.data.ingested} (${outcome.requestId ?? "-"})`,
    );
    return { status: "attributed", ...outcome.data, requestId: outcome.requestId };
  }

  /** One direct request with a short retry budget: a few attempts within about 5 seconds. */
  async #direct<T>(
    path: string,
    apiKey: string,
    body: string,
    eventIds: string[],
    successStatus: number,
    parse: (json: unknown, requestId: string | undefined) => T | undefined,
  ): Promise<{ data: T; requestId: string | undefined }> {
    const config = this.#config;
    const deadline = this.#clock.now() + config.maxDirectMs;
    let lastError: GraytowerError | undefined;
    for (let attempt = 1; attempt <= config.maxDirectAttempts; attempt++) {
      const remaining = deadline - this.#clock.now();
      if (remaining <= 0) break;
      const result = await postJson({
        url: config.baseUrl + path,
        apiKey,
        body,
        userAgent: this.#userAgent,
        timeoutMs: Math.min(config.timeoutMs, remaining),
        fetch: this.#fetch,
        clock: this.#clock,
        redirect: this.#redirect,
      });
      const outcome = interpret(result, successStatus, eventIds, parse);
      if (outcome.kind === "ok") return { data: outcome.data, requestId: outcome.requestId };
      if (outcome.kind === "permanent") throw outcome.error;

      lastError = outcome.error;
      const retryAfterMs = outcome.kind === "quota" ? outcome.waitMs : outcome.retryAfterMs;
      if (retryAfterMs !== undefined && retryAfterMs >= DIRECT_MAX_RETRY_AFTER_MS) {
        throw outcome.error;
      }
      if (attempt === config.maxDirectAttempts) break;
      const delay = Math.max(
        DIRECT_DELAYS_MS[attempt - 1] ?? DIRECT_DELAYS_MS[DIRECT_DELAYS_MS.length - 1] ?? 0,
        retryAfterMs ?? 0,
      );
      if (this.#clock.now() + delay >= deadline) break;
      this.#log(`${path} failed: ${outcome.error.code}, retrying in ${delay}ms`);
      await sleep(this.#clock, delay);
    }
    throw (
      lastError ??
      new NetworkError("No response within the time limit.", { code: "timeout", eventIds })
    );
  }

  #throwIfClosed(): void {
    if (this.#closed) {
      throw new GraytowerError("The client was shut down. Create a new one to send more.", {
        code: "client_shutdown",
      });
    }
  }

  // Reporting ---------------------------------------------------------------------------------

  #report(error: GraytowerError, log = true): void {
    if (this.#onError) {
      try {
        this.#onError(error);
      } catch {
        // onError must never break the host app.
      }
      return;
    }
    if (!log) return;
    const now = this.#clock.now();
    const last = this.#lastLogged.get(error.code);
    if (last !== undefined && now - last < ERROR_LOG_INTERVAL_MS) return;
    this.#lastLogged.set(error.code, now);
    const ids = error.eventIds.length > 0 ? ` (${error.eventIds.length} events)` : "";
    const requestId = error.requestId ? ` Request-Id: ${error.requestId}` : "";
    this.#logger.error(`[graytower] ${error.code}: ${error.message}${ids}${requestId}`);
  }

  /** A conflict isn't an error, so it never reaches `onError`; it's logged once per code every 5 minutes. */
  #warnConflict(code: string, op: Operation): void {
    const label = operationLabel(op);
    this.#log(`${label} ${op.eventId}: conflict (${code})`);
    const key = `conflict:${code}`;
    const now = this.#clock.now();
    const last = this.#lastLogged.get(key);
    if (last !== undefined && now - last < ERROR_LOG_INTERVAL_MS) return;
    this.#lastLogged.set(key, now);
    this.#logger.warn(
      `[graytower] conflict (${code}) on ${label}: the visitor and user weren't linked. Send it with { send: true } or send() to read the answer.`,
    );
  }

  #warnOnce(key: string, message: string): void {
    if (this.#warned.has(key)) return;
    this.#warned.add(key);
    this.#logger.warn(message);
  }

  #log(message: string): void {
    if (this.#debug) this.#logger.debug(`[graytower] ${message}`);
  }
}
