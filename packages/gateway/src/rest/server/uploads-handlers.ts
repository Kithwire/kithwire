import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import { v4 as uuidv4 } from "uuid";
import { GatewayConfig } from "../../config";
import { UploadReservationRepository } from "../../db/upload-reservations";
import { RateLimiters } from "../../rate-limit/rate-limiters";
import {
  ObjectStorage,
  PRESIGNED_URL_TTL_SECONDS,
} from "../../s3/object-storage";
import { uploadKey } from "../../s3/storage-keys";
import {
  fileExtension,
  servedContentType,
  uploadLimit,
} from "../../validation/upload-policy";
import { RestApi } from "../api/api";
import { CurrentUser } from "../api/authorization";
import { BadRequest, TooManyRequests } from "../api/rest-errors";

const BYTES_PER_MEGABYTE = 1024 * 1024;

const BUDGET_REFUSALS = {
  uploads: "Too many uploads are waiting for a message",
  bytes: "Uploads waiting for a message exceed the size limit",
} as const;

// The extension an upload is stored under and the type it is served as, when
// the file may be uploaded at this size.
const admitFile = Effect.fnUntraced(function* (
  fileName: string,
  fileSize: number,
) {
  const extension = fileExtension(fileName);
  const maxBytes = uploadLimit(extension);
  const mimeType = servedContentType(fileName);
  if (maxBytes === undefined || mimeType === undefined) {
    return yield* new BadRequest({
      error: extension
        ? `File extension .${extension} not allowed`
        : "File must have an allowed extension",
    });
  }
  if (fileSize > maxBytes) {
    return yield* new BadRequest({
      error: `File size exceeds ${maxBytes / BYTES_PER_MEGABYTE}MB limit`,
    });
  }
  return { extension, mimeType };
});

export const UploadsHandlers = HttpApiBuilder.group(
  RestApi,
  "uploads",
  Effect.fn("UploadsHandlers")(function* (handlers) {
    const objectStorage = yield* ObjectStorage;
    const reservations = yield* UploadReservationRepository;
    const limits = yield* RateLimiters;
    const config = yield* GatewayConfig;
    const budget = {
      maxUploads: config.uploadPendingMaxPerUser,
      maxBytes: config.uploadPendingMaxBytesPerUser,
    };

    return handlers.handle(
      "presign",
      Effect.fn("UploadsHandlers.presign")(function* ({ params, payload }) {
        const { applicationId, userId } = yield* CurrentUser;
        const { extension, mimeType } = yield* admitFile(
          payload.file_name,
          payload.file_size,
        );
        if (!(yield* limits.upload({ applicationId, userId })))
          return yield* new TooManyRequests({ error: "Rate limit exceeded" });

        // The reservation is what a file message later consumes: the URL
        // alone attaches nothing (upload-confirmation.ts). It expires with
        // the URL, by the database's clock.
        const reservation = yield* reservations
          .reserve(
            {
              storageKey: uploadKey(
                applicationId,
                params.channelId,
                uuidv4(),
                extension,
              ),
              applicationId,
              channelId: params.channelId,
              userId,
              fileSize: payload.file_size,
              mimeType,
              lifetimeSeconds: PRESIGNED_URL_TTL_SECONDS,
            },
            budget,
          )
          .pipe(
            Effect.catchTag("UploadBudgetExceeded", (exceeded) =>
              Effect.fail(
                new TooManyRequests({ error: BUDGET_REFUSALS[exceeded.limit] }),
              ),
            ),
          );
        return {
          upload_url: yield* objectStorage.presignPut(
            reservation.storage_key,
            payload.mime_type,
            reservation.file_size,
          ),
          storage_key: reservation.storage_key,
          expires_at: reservation.expires_at.toISOString(),
        };
      }),
    );
  }),
);
