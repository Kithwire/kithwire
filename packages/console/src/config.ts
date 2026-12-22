// The gateway's origin. Empty means the Console's own origin, which is how the
// gateway serves it; `pnpm console:dev` points it at the gateway on :3100.
export const API_ORIGIN = (
  process.env.NEXT_PUBLIC_KITHWIRE_API_ORIGIN ?? ""
).replace(/\/+$/, "");

// Next prefixes links with the basePath itself; full-page navigations do not.
export const BASE_PATH = "/console";
