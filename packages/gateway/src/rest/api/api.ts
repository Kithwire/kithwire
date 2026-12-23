import { SessionApi } from "./session-api";
import { AdminApi } from "./admin-api";
import { AdminApiKeysApi } from "./admin-api-keys-api";
import { AdminApplicationApi } from "./admin-application-api";
import { AdminContentApi } from "./admin-content-api";
import { AdminDirectoryApi } from "./admin-directory-api";
import { AdminDeploymentApi } from "./admin-deployment-api";
import { AdminPushApi } from "./admin-push-api";
import { AdminWebhooksApi } from "./admin-webhooks-api";
import { HttpApi } from "effect/http-api";
import { ChannelsApi } from "./channels-api";
import { MessagesApi } from "./messages-api";
import { PushDevicesApi } from "./push-devices-api";
import { ReadReceiptsApi } from "./read-receipts-api";
import { SearchApi } from "./search-api";
import { SystemApi } from "./system-api";
import { UploadsApi } from "./uploads-api";

// A request may carry nothing the schemas do not name: an unknown query
// parameter or body property is a 400.
const STRICT = { onExcessProperty: "error" } as const;

export class RestApi extends HttpApi.make("kithwire")
  .add(
    AdminDeploymentApi,
    AdminApi,
    AdminApplicationApi,
    AdminDirectoryApi,
    AdminContentApi,
    AdminApiKeysApi,
    AdminWebhooksApi,
    AdminPushApi,
    SessionApi,
    ChannelsApi,
    MessagesApi,
    UploadsApi,
    SearchApi,
    ReadReceiptsApi,
    PushDevicesApi,
    SystemApi,
  )
  .annotate(HttpApi.QueryParseOptions, STRICT)
  .annotate(HttpApi.PayloadParseOptions, STRICT) {}
