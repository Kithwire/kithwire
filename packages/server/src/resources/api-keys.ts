import type { AdminHttp, RequestOptions } from "../http";
import { walkPages } from "../pagination";
import type {
  ApiKey,
  ApiKeyChanges,
  ApiKeyWithSecret,
  NewApiKey,
  Page,
  PageParams,
  WalkParams,
} from "../types";
import * as wire from "../wire";

/**
 * The Application's API keys. Every method needs `api_keys.manage`, and a key
 * can neither grant, nor change a key that holds, an action it lacks itself.
 */
export interface ApiKeysResource {
  list(params?: PageParams, options?: RequestOptions): Promise<Page<ApiKey>>;
  listAll(
    params?: WalkParams<PageParams>,
    options?: RequestOptions,
  ): AsyncGenerator<ApiKey>;
  /** The secret is in the answer, this once. Never retried: a name is unique among unrevoked keys. */
  create(key: NewApiKey, options?: RequestOptions): Promise<ApiKeyWithSecret>;
  /** Changes the name or the grants. */
  update(
    keyId: string,
    changes: ApiKeyChanges,
    options?: RequestOptions,
  ): Promise<ApiKey>;
  /** Replaces the secret; the old one stops working at once. Never retried. */
  roll(keyId: string, options?: RequestOptions): Promise<ApiKeyWithSecret>;
  /**
   * Ends the key at once. Never retried: a key that is already revoked answers
   * 404 like one that never existed, so after a failure without an answer, a
   * KithwireNotFoundError from your own repeat means the key is gone.
   */
  revoke(keyId: string, options?: RequestOptions): Promise<void>;
}

export const createApiKeysResource = (http: AdminHttp): ApiKeysResource => {
  const list: ApiKeysResource["list"] = (params = {}, options) =>
    http.call(
      "apiKeys.list",
      () => ({ params: {}, query: wire.encode.page(params) }),
      wire.apiKeyPage,
      options,
    );
  return {
    list,
    listAll: (params = {}, options) =>
      walkPages((cursor) => list({ ...params, cursor }, options)),
    create: (key, options) =>
      http.call(
        "apiKeys.create",
        () => ({ params: {}, body: wire.encode.newApiKey(key) }),
        wire.apiKeyWithSecret,
        options,
      ),
    update: (keyId, changes, options) =>
      http.call(
        "apiKeys.update",
        () => ({
          params: { keyId },
          body: wire.encode.apiKeyChanges(changes),
        }),
        wire.apiKey,
        options,
      ),
    roll: (keyId, options) =>
      http.call(
        "apiKeys.roll",
        () => ({ params: { keyId } }),
        wire.apiKeyWithSecret,
        options,
      ),
    revoke: (keyId, options) =>
      http.call(
        "apiKeys.revoke",
        () => ({ params: { keyId } }),
        wire.none,
        options,
      ),
  };
};
