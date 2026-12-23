import type { AdminHttp, RequestOptions } from "../http";
import type { PushChanges, PushStatus, PushTestResult } from "../types";
import * as wire from "../wire";

/**
 * How the Application pushes new Messages to Users who are offline
 * (docs/push-notifications.md). Every method needs `push.manage`;
 * `includeContent: true` needs `messages.read` as well.
 */
export interface PushResource {
  /** The configuration, or null before credentials are saved, and how many devices are registered. */
  get(options?: RequestOptions): Promise<PushStatus>;
  /**
   * Creates the configuration, which takes `serviceAccount`, or changes the
   * fields given. The private key is stored encrypted and never answered.
   */
  save(changes: PushChanges, options?: RequestOptions): Promise<PushStatus>;
  /**
   * Deletes the credentials; devices stay registered. Never retried: a second
   * deletion answers 404.
   */
  remove(options?: RequestOptions): Promise<void>;
  /**
   * Sends a test notification to each of the User's devices now, and answers
   * what Firebase said of each. Never retried: a repeat notifies again.
   */
  test(userId: string, options?: RequestOptions): Promise<PushTestResult>;
}

export const createPushResource = (http: AdminHttp): PushResource => ({
  get: (options) =>
    http.call("push.get", () => ({ params: {} }), wire.pushStatus, options),
  save: (changes, options) =>
    http.call(
      "push.save",
      () => ({ params: {}, body: wire.encode.pushChanges(changes) }),
      wire.pushStatus,
      options,
    ),
  remove: (options) =>
    http.call("push.remove", () => ({ params: {} }), wire.none, options),
  test: (userId, options) =>
    http.call(
      "push.test",
      () => ({ params: {}, body: { user_id: userId } }),
      wire.pushTest,
      options,
    ),
});
