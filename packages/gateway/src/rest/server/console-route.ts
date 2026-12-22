import { Effect, FileSystem, Layer, Path } from "effect";
import {
  Headers,
  HttpMiddleware,
  HttpRouter,
  HttpServerError,
  HttpServerRequest,
  HttpServerResponse,
  HttpStaticServer,
} from "effect/http";
import { GatewayConfig } from "../../config";
import {
  IMMUTABLE,
  makePageHeaders,
  type PageHeaders,
  REVALIDATE,
} from "./console-headers";

// The Console's static export (packages/console, `output: "export"`,
// `basePath: "/console"`, `trailingSlash: true`) at /console, beside HttpApi
// like /api/auth: a page is `/console/<section>/` → `<section>/index.html`,
// hashed assets live under `/console/_next/static/`. HttpStaticServer confines
// files to the directory and answers ETags, conditional requests and ranges;
// this route adds the trailing-slash redirect, the export's 404 page, cache
// policy and the pages' security headers. Not part of RestApi or openapi.json.
// Every Console route is a prerendered page (state travels in the query), so
// a page the export lacks is a mistyped or stale link, never a client route.
//
// With the Console disabled the route does not exist. With it enabled but its
// export missing, startup logs a warning and /console answers 404: chat and the
// Admin API do not depend on the Console's files, and development and tests
// run without building it. The image always includes the export.

const PREFIX = "/console";
const ASSETS = "/_next/";
const HASHED_ASSETS = "/_next/static/";
const INDEX = "/index.html";
const NOT_FOUND_PAGE = "/404.html";
// Never a 304 or a partial answer for the 404 page: its validators are not
// those of the URL asked for.
const CONDITIONAL_HEADERS = [
  "if-none-match",
  "if-modified-since",
  "if-range",
  "range",
];

const splitUrl = (url: string): [pathname: string, search: string] => {
  const query = url.indexOf("?");
  return query === -1 ? [url, ""] : [url.slice(0, query), url.slice(query)];
};

// A path that could name something outside the export, whatever the server
// would make of it: undecodable, a NUL, a backslash or a dot-dot segment.
// HttpStaticServer also refuses to leave its root; this answers 404 before any
// fallback could turn such a request into a page.
const isConfined = (pathname: string) => {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return false;
  }
  return (
    !decoded.includes("\u0000") &&
    !decoded.includes("\\") &&
    !decoded.split("/").includes("..")
  );
};

const isRouteNotFound = (error: HttpServerError.HttpServerError) =>
  error.reason._tag === "RouteNotFound";

const notFound = (request: HttpServerRequest.HttpServerRequest) =>
  Effect.fail(
    new HttpServerError.HttpServerError({
      reason: new HttpServerError.RouteNotFound({ request }),
    }),
  );

// The 404 page as the answer to another URL: status 404, without the
// validators of its own file.
const asNotFound = (response: HttpServerResponse.HttpServerResponse) =>
  HttpServerResponse.setStatus(
    HttpServerResponse.removeHeader(
      HttpServerResponse.removeHeader(response, "etag"),
      "last-modified",
    ),
    404,
  );

const withHeaders = (
  response: HttpServerResponse.HttpServerResponse,
  pathname: string,
  pageHeaders: PageHeaders,
) => {
  const page = response.headers["content-type"]?.startsWith("text/html");
  return HttpServerResponse.setHeaders(response, {
    "Cache-Control": pathname.startsWith(HASHED_ASSETS)
      ? IMMUTABLE
      : REVALIDATE,
    "X-Content-Type-Options": "nosniff",
    ...(page ? pageHeaders : {}),
  });
};

const makeConsoleRoutes = Effect.fn("ConsoleRoute.make")(function* (
  root: string,
) {
  const path = yield* Path.Path;
  const files = yield* HttpStaticServer.make({ root, index: "index.html" });
  const pageHeaders = yield* makePageHeaders(root);
  // The export's file at `url`, a path relative to the export's root.
  const fileAt = (
    request: HttpServerRequest.HttpServerRequest,
    url: string,
    headers = request.headers,
  ) =>
    Effect.provideService(
      files,
      HttpServerRequest.HttpServerRequest,
      request.modify({ url, headers }),
    );
  // The export's 404.html, answered with status 404; `error` when the export
  // has none.
  const notFoundPage = (
    request: HttpServerRequest.HttpServerRequest,
    error: HttpServerError.HttpServerError,
  ) =>
    fileAt(
      request,
      NOT_FOUND_PAGE,
      Headers.removeMany(request.headers, CONDITIONAL_HEADERS),
    ).pipe(
      Effect.map(asNotFound),
      Effect.catchIf(isRouteNotFound, () => Effect.fail(error)),
    );

  const serve = Effect.fn("ConsoleRoute.serve")(function* (
    request: HttpServerRequest.HttpServerRequest,
  ) {
    const [pathname, search] = splitUrl(request.url.slice(PREFIX.length));
    if (!isConfined(pathname)) return yield* notFound(request);
    const asset = pathname.startsWith(ASSETS);
    if (asset) yield* HttpMiddleware.withLoggerDisabled(Effect.void);
    const page = !asset && path.extname(pathname) === "";
    // Next's trailingSlash form, as `next start` would redirect (/console
    // included).
    if (page && !pathname.endsWith("/"))
      return HttpServerResponse.redirect(`${PREFIX}${pathname}/${search}`, {
        status: 308,
      });
    const response = yield* fileAt(request, pathname).pipe(
      Effect.catchIf(
        isRouteNotFound,
        // A page the export does not have: its 404 page. Assets stay bare
        // 404s.
        (error) => (page ? notFoundPage(request, error) : Effect.fail(error)),
        // Unreadable files are defects: logged, and a 500.
        (error) => Effect.die(error),
      ),
    );
    return withHeaders(response, pathname, pageHeaders);
  });

  // The router also matches /console itself here, which redirects to /console/.
  return HttpRouter.add("GET", `${PREFIX}/*`, serve);
});

export const ConsoleRoute = Layer.unwrap(
  Effect.gen(function* () {
    const { console: settings } = yield* GatewayConfig;
    if (!settings.enabled) return Layer.empty;
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = path.resolve(settings.directory);
    const present = yield* fileSystem
      .exists(path.join(root, INDEX))
      .pipe(Effect.orElseSucceed(() => false));
    if (present) return yield* makeConsoleRoutes(root);
    yield* Effect.logWarning(
      `Console files not found: ${path.join(root, INDEX)} does not exist, so /console answers 404. Build @kithwire/console or set CONSOLE_DIR.`,
    );
    return Layer.empty;
  }),
);
