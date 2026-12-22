import { rethrowAsync } from "../client/deps";
import type { Unsubscribe } from "../types/common";

export type PubSubHandler<T> = (data: T) => void;

export interface PubSub<EventMap extends Record<string, any>> {
  publish<K extends keyof EventMap>(event: K, data: EventMap[K]): void;
  subscribe<K extends keyof EventMap>(
    event: K,
    handler: PubSubHandler<EventMap[K]>,
  ): Unsubscribe;
}

/** Calls each handler in turn; one that throws is reported, not propagated. */
export function deliverIsolated<T>(
  handlers: Iterable<(data: T) => void>,
  data: T,
  reportError: (error: unknown) => void,
): void {
  for (const handler of handlers) {
    try {
      handler(data);
    } catch (error) {
      reportError(error);
    }
  }
}

export function createPubSub<EventMap extends Record<string, any>>(
  reportError: (error: unknown) => void = rethrowAsync,
): PubSub<EventMap> {
  const listeners = new Map<keyof EventMap, Set<PubSubHandler<never>>>();

  return {
    publish<K extends keyof EventMap>(event: K, data: EventMap[K]): void {
      const handlers = listeners.get(event) as
        | Set<PubSubHandler<EventMap[K]>>
        | undefined;
      if (handlers) deliverIsolated(handlers, data, reportError);
    },

    subscribe<K extends keyof EventMap>(
      event: K,
      handler: PubSubHandler<EventMap[K]>,
    ): Unsubscribe {
      let handlers = listeners.get(event);
      if (!handlers) {
        handlers = new Set();
        listeners.set(event, handlers);
      }
      const subscribed = handlers;
      subscribed.add(handler as PubSubHandler<never>);

      return () => {
        subscribed.delete(handler as PubSubHandler<never>);
        if (subscribed.size === 0) listeners.delete(event);
      };
    },
  };
}
