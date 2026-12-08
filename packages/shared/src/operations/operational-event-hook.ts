/**
 * The alerting hook components emit operational events to (M1-12 AC8). Injected like a logger, so a
 * step names what a human must notice without knowing where it goes.
 */
import { type Clock, systemClock } from '../http/clock.js';
import {
  createOperationalEvent,
  type OperationalEvent,
  type OperationalEventInput,
} from './operational-event.js';

/**
 * Receives every event a hook emits. Synchronous and side-effect-light by contract (a log line, an
 * in-memory append). It must not do I/O, so emitting can never stall or reorder an ingest step. A
 * sink that throws is a bug, and the error propagates out of `emit`. To persist events, record
 * them and write them with the run's own row.
 */
export type OperationalEventSink = (event: OperationalEvent) => void;

/** The alerting hook a component emits to. Injected like a logger. */
export interface OperationalEventHook {
  /** Builds the event (createOperationalEvent, stamped by the hook's clock), hands it to every sink in order, and returns it. */
  readonly emit: (input: OperationalEventInput) => OperationalEvent;
}

/** @throws RangeError when `sinks` is empty: a hook nobody hears would swallow alerts. */
export function createOperationalEventHook(options: {
  readonly sinks: readonly OperationalEventSink[];
  /** Default systemClock. Only `now` is read. */
  readonly clock?: Pick<Clock, 'now'> | undefined;
}): OperationalEventHook {
  if (options.sinks.length === 0) {
    throw new RangeError(
      'createOperationalEventHook: at least one sink is required; a hook nobody hears would swallow alerts',
    );
  }
  const sinks = Object.freeze([...options.sinks]);
  const clock = options.clock ?? systemClock;
  return Object.freeze({
    emit: (input: OperationalEventInput): OperationalEvent => {
      const event = createOperationalEvent(input, clock.now());
      for (const sink of sinks) {
        sink(event);
      }
      return event;
    },
  });
}
