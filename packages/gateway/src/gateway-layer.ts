import { OutboxWake } from "./fanout/outbox-wake";
import { messageOutboxLayer } from "./fanout/message-outbox";
import { outboxRecoveryLayer } from "./fanout/outbox-recovery";
import { AuthorizationSnapshots } from "./auth/authorization-snapshots";
import { RevokedSessions } from "./auth/revoked-sessions";
import { Layer } from "effect";
import { type Config, GatewayConfig } from "./config";
import { AttachmentRepository } from "./db/attachments";
import { ChannelRepository } from "./db/channels";
import { MessageRepository } from "./db/messages";
import { ParticipantRepository } from "./db/participants";
import { type ListenerProbeOptions, PgListener } from "./db/pg-listener";
import { postgresClientLayer } from "./db/postgres-client";
import { ReadReceiptRepository } from "./db/read-receipts";
import type { FanoutRetryOptions } from "./fanout/fanout-retry";
import { notifierLayer } from "./fanout/notifier";
import { Metrics } from "./observability/metrics";
import { RateLimiters } from "./rate-limit/rate-limiters";
import {
  UserRateLimits,
  userRateLimitRefreshLayer,
} from "./rate-limit/user-rate-limits";
import { ObjectStorage } from "./s3/object-storage";
import { uploadCleanupLayer } from "./s3/upload-cleanup";
import { UploadReservationRepository } from "./db/upload-reservations";
import { UserProfiles } from "./user-profile/user-profiles";
import { Presence } from "./presence/presence";
import { ConnectionAdmission } from "./ws/connection-admission";
import { ConnectionSlots } from "./ws/connection-slots";
import { Connections } from "./ws/connections";
import { FrameHandlers } from "./ws/frame-handlers";
import { SessionExpiry } from "./ws/session-expiry";
import { Streams } from "./ws/streams";
import { Typing } from "./ws/typing";

import { IdentityRepository } from "./db/identities";
import { SessionRepository } from "./db/sessions";
import { AdminAuditLog } from "./db/admin-audit-log";
import { ApiKeyRepository } from "./db/api-keys";
import { ApiKeyUsage } from "./auth/api-key-usage";
import { SessionAuth } from "./auth/session-auth";
import { capabilityRefreshLayer } from "./ws/capability-refresh";
import { sessionRevocationLayer } from "./ws/session-revocation";
import { ResourceBindings } from "./auth/resource-bindings";
import { Access } from "./auth/access";
import { OperatorAuth } from "./auth/operators/operator-auth";
import { ownerBootstrapLayer } from "./auth/operators/owner-bootstrap";
import { ApplicationRepository } from "./db/applications";
import { OperatorRepository } from "./db/operators";
import { AdminChannelRepository } from "./db/admin-channels";
import { AdminUserRepository } from "./db/admin-users";
import { PushConfigRepository } from "./db/push-configs";
import { PushDeliveryRepository } from "./db/push-deliveries";
import { PushDeviceRepository } from "./db/push-devices";
import { WebhookDeliveryRepository } from "./db/webhook-deliveries";
import { WebhookEndpointRepository } from "./db/webhook-endpoints";
import { pushWorkerLayer } from "./push/delivery-worker";
import { FcmClient } from "./push/fcm-client";
import { PushWake } from "./push/wake";
import { webhookWorkerLayer } from "./webhooks/delivery-worker";
import { WebhookDestinations } from "./webhooks/destination";
import { WebhookTransport } from "./webhooks/transport";
import { WebhookWake } from "./webhooks/wake";

const repositories = Layer.mergeAll(
  IdentityRepository.layer,
  AdminAuditLog.layer,
  ApiKeyRepository.layer,
  ApplicationRepository.layer,
  AdminChannelRepository.layer,
  AdminUserRepository.layer,
  OperatorRepository.layer,
  SessionRepository.layer,
  AttachmentRepository.layer,
  ChannelRepository.layer,
  MessageRepository.layer,
  ParticipantRepository.layer,
  ReadReceiptRepository.layer,
  WebhookEndpointRepository.layer,
  WebhookDeliveryRepository.layer,
  PushConfigRepository.layer,
  PushDeviceRepository.layer,
  PushDeliveryRepository.layer,
  UploadReservationRepository.layer,
);

const externalServices = Layer.mergeAll(
  ObjectStorage.layer,
  RateLimiters.layer.pipe(Layer.provideMerge(UserRateLimits.layer)),
  WebhookDestinations.layer,
  WebhookTransport.layer,
  FcmClient.layer,
  UserProfiles.layer,
);

// Everything that reads Postgres or calls another service.
export const servicesLayer = (config: Config) =>
  Layer.mergeAll(
    SessionAuth.layer,
    Access.layer,
    ResourceBindings.layer,
    ApiKeyUsage.layer,
    ownerBootstrapLayer,
  ).pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        externalServices,
        AuthorizationSnapshots.layer,
        RevokedSessions.layer,
        // Better Auth's own pool, released after the HTTP server stops.
        OperatorAuth.layer,
      ).pipe(Layer.provideMerge(repositories)),
    ),
    Layer.provideMerge(
      Layer.mergeAll(
        postgresClientLayer,
        Metrics.layer,
        OutboxWake.layer,
        WebhookWake.layer,
        PushWake.layer,
      ),
    ),
    Layer.provideMerge(GatewayConfig.layer(config)),
  );

export interface RealtimeOptions {
  listenerProbe: ListenerProbeOptions;
  fanoutRetry: FanoutRetryOptions;
}

// What a connection's timers and cleanup are owned by.
const connectionServices = Layer.mergeAll(
  Presence.layer,
  Typing.layer,
  Streams.layer,
  SessionExpiry.layer,
);

// The one place the gateway's services are wired together.
export const gatewayLayer = (
  config: Config,
  { listenerProbe, fanoutRetry }: RealtimeOptions,
) =>
  Layer.mergeAll(
    notifierLayer(fanoutRetry),
    messageOutboxLayer,
    outboxRecoveryLayer,
    webhookWorkerLayer,
    pushWorkerLayer,
    uploadCleanupLayer,
    sessionRevocationLayer,
    userRateLimitRefreshLayer,
    capabilityRefreshLayer,
    ConnectionAdmission.layer,
    ConnectionSlots.layer,
  ).pipe(
    Layer.provideMerge(FrameHandlers.layer),
    Layer.provideMerge(connectionServices),
    Layer.provideMerge(Connections.layer),
    Layer.provideMerge(PgListener.layer(listenerProbe)),
    Layer.provideMerge(servicesLayer(config)),
  );
