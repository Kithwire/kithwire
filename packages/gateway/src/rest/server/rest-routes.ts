import { SessionHandlers } from "./session-handlers";
import { AdminHandlers } from "./admin-handlers";
import { AdminActorResolver } from "./admin-actor";
import { ApiKeyHandlers } from "./admin-api-key-handlers";
import { ApplicationHandlers } from "./admin-application-handlers";
import { ContentHandlers } from "./admin-content-handlers";
import { DirectoryHandlers } from "./admin-directory-handlers";
import {
  AdminAuthorizationLayer,
  DeploymentAuthorizationLayer,
} from "./admin-authorization-layer";
import { DeploymentHandlers } from "./admin-deployment-handlers";
import { PushHandlers } from "./admin-push-handlers";
import { WebhookHandlers } from "./admin-webhook-handlers";
import { OperatorAuthRoute } from "./operator-auth-route";
import { ConsoleRoute } from "./console-route";
import { Effect, Layer } from "effect";
import {
  HttpRouter,
  HttpMiddleware,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";
import { HttpApiBuilder } from "effect/http-api";
import { RestApi } from "../api/api";
import { AuthenticationLayer, AuthorizationLayer } from "./authorization-layer";
import { ChannelsHandlers } from "./channels-handlers";
import { CorsLayer } from "./cors";
import { ErrorResponsesLayer } from "./error-responses";
import { MessagesHandlers } from "./messages-handlers";
import { PushDevicesHandlers } from "./push-devices-handlers";
import { ReadReceiptsHandlers } from "./read-receipts-handlers";
import { SearchHandlers } from "./search-handlers";
import { SystemHandlers } from "./system-handlers";
import { UploadsHandlers } from "./uploads-handlers";

// The middleware is provided to the handlers and to the builder alike: the
// builder resolves it when it builds the routes.
const handlers = Layer.mergeAll(
  DeploymentHandlers,
  AdminHandlers,
  ApplicationHandlers,
  DirectoryHandlers,
  ContentHandlers,
  ApiKeyHandlers,
  WebhookHandlers,
  PushHandlers,
  SessionHandlers,
  ChannelsHandlers,
  MessagesHandlers,
  UploadsHandlers,
  SearchHandlers,
  ReadReceiptsHandlers,
  PushDevicesHandlers,
  SystemHandlers,
).pipe(
  Layer.provideMerge(
    Layer.mergeAll(
      AuthenticationLayer,
      AuthorizationLayer,
      Layer.mergeAll(
        AdminAuthorizationLayer,
        DeploymentAuthorizationLayer,
      ).pipe(Layer.provide(AdminActorResolver.layer)),
    ),
  ),
);

const apiRoutes = HttpApiBuilder.layer(RestApi).pipe(Layer.provide(handlers));

// REST, Better Auth's /api/auth, the Console's files at /console, and the
// fallback for /ws requests that Node did not upgrade.
export const restRoutesLayer = Layer.mergeAll(
  apiRoutes,
  OperatorAuthRoute,
  ConsoleRoute,
  HttpRouter.add(
    "GET",
    "/ws",
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      yield* HttpMiddleware.withLoggerDisabled(Effect.void);
      return HttpServerResponse.empty({
        status:
          request.headers["upgrade"]?.toLowerCase() === "websocket" ? 400 : 404,
      });
    }),
  ),
  CorsLayer,
  ErrorResponsesLayer,
);
