import { createServer, type Server } from "node:http";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import { Context, Effect, Layer, Scope } from "effect";
import { HttpServer, HttpServerError } from "effect/http";
import * as NetAddress from "effect/net/NetAddress";
import { GatewayConfig } from "../config";
interface HttpServerOptions {
  readonly host: string;
  readonly port: number;
}

export class GatewayHttpServer extends Context.Service<
  GatewayHttpServer,
  Server
>()("@kithwire/gateway/ws/GatewayHttpServer") {}

// Declining other Upgrade values preserves Node's HTTP parser and REST bodies.
const createGatewayHttpServer = () =>
  createServer({
    shouldUpgradeCallback: (request) =>
      request.headers.upgrade?.toLowerCase() === "websocket",
  });

// NodeHttpServer.make's HTTP ownership, with upgrade dispatch owned separately.
export const gatewayHttpServerLayer = ({ host, port }: HttpServerOptions) =>
  Layer.effectContext(
    Effect.gen(function* () {
      const { httpListenBacklog } = yield* GatewayConfig;
      const scope = yield* Effect.scope;
      const server = createGatewayHttpServer();
      const shutdown = yield* Effect.callback<void>((resume) => {
        if (!server.listening) return resume(Effect.void);
        server.close((error) =>
          resume(error ? Effect.die(error) : Effect.void),
        );
      }).pipe(Effect.cached);
      yield* Scope.addFinalizer(scope, shutdown);
      yield* Effect.callback<void, HttpServerError.ServeError>((resume) => {
        const onError = (cause: Error) =>
          resume(Effect.fail(new HttpServerError.ServeError({ cause })));
        server.on("error", onError);
        server.listen({ host, port, backlog: httpListenBacklog }, () => {
          server.off("error", onError);
          resume(Effect.void);
        });
        return Effect.sync(() => {
          server.off("error", onError);
        });
      });
      const address = server.address()!;
      const bound = yield* typeof address === "string"
        ? Effect.succeed(NetAddress.unixPathAddress(address))
        : Effect.fromResult(
            NetAddress.inetAddressFromIpString(address.address, address.port),
          ).pipe(
            Effect.mapError(
              (cause) => new HttpServerError.ServeError({ cause }),
            ),
          );
      const http = HttpServer.make({
        address: bound,
        serve: Effect.fnUntraced(function* (app, middleware) {
          const serving = yield* Effect.scope;
          const requests = Scope.forkUnsafe(serving, "parallel");
          const handler = yield* NodeHttpServer.makeHandler(app, {
            scope: requests,
            middleware,
          });
          yield* Scope.addFinalizer(
            serving,
            Effect.sync(() => {
              server.off("request", handler);
            }).pipe(
              Effect.andThen(
                shutdown.pipe(
                  Effect.timeoutOrElse({
                    duration: "20 seconds",
                    orElse: () => Effect.void,
                  }),
                ),
              ),
            ),
          );
          server.on("request", handler);
        }),
      });
      return Context.make(HttpServer.HttpServer, http).pipe(
        Context.add(GatewayHttpServer, server),
      );
    }),
  ).pipe(Layer.provideMerge(NodeHttpServer.layerHttpServices));
