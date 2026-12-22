import type { AdminHttp, RequestOptions } from "../http";
import type { Application, ApplicationChanges, Policy } from "../types";
import * as wire from "../wire";

export interface ApplicationResource {
  /** The Application's settings. Grant: `application.read`. */
  get(options?: RequestOptions): Promise<Application>;
  /** Changes the name, push URL or session lifetimes. Grant: `application.write`. */
  update(
    changes: ApplicationChanges,
    options?: RequestOptions,
  ): Promise<Application>;
}

export interface PolicyResource {
  /** What Users may do on client routes and the socket. Grant: `application.read`. */
  get(options?: RequestOptions): Promise<Policy>;
  /** Replaces the whole policy. Grant: `policy.write`. */
  replace(policy: Policy, options?: RequestOptions): Promise<Policy>;
}

export const createApplicationResource = (
  http: AdminHttp,
): ApplicationResource => ({
  get: (options) =>
    http.call(
      "application.get",
      () => ({ params: {} }),
      wire.application,
      options,
    ),
  update: (changes, options) =>
    http.call(
      "application.update",
      () => ({ params: {}, body: wire.encode.applicationChanges(changes) }),
      wire.application,
      options,
    ),
});

export const createPolicyResource = (http: AdminHttp): PolicyResource => ({
  get: (options) =>
    http.call("admin.getPolicy", () => ({ params: {} }), wire.policy, options),
  replace: (policy, options) =>
    http.call(
      "admin.putPolicy",
      () => ({ params: {}, body: wire.encode.policy(policy) }),
      wire.policy,
      options,
    ),
});
