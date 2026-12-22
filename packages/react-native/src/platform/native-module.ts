/** The optional native module a platform service needs is not installed. */
export class NativeModuleUnavailableError extends Error {
  constructor(readonly moduleName: string) {
    super(`${moduleName} is not installed`);
    this.name = "NativeModuleUnavailableError";
  }
}

/**
 * What a service's loader throws when its optional native module is missing.
 *
 * Each loader calls `require` directly inside its own `try` block: Metro
 * bundles a missing module as optional only when the `require` is written
 * there (and `transformer.allowOptionalDependencies` is on, as it is in
 * `@react-native/metro-config`). Behind a helper it would be a hard
 * dependency, and a host without every optional module would not bundle.
 */
export function unavailable(moduleName: string): never {
  throw new NativeModuleUnavailableError(moduleName);
}

/** The last path segment of a file URI, used when a picker reports no name. */
export function fileNameFromUri(uri: string): string {
  const segment = uri.split(/[/?#]/).filter(Boolean).at(-1);
  return segment ? decodeURIComponent(segment) : uri;
}
