import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema } from "effect/http-api";
import { FILE_NAME_MAX, MIME_TYPE_MAX } from "../../validation/schemas";
import { Authorization } from "./authorization";
import { BadRequest, Forbidden, TooManyRequests } from "./rest-errors";
import { FileSize, NO_QUERY, text, Uuid } from "./wire-schemas";

export class UploadsApi extends HttpApiGroup.make("uploads")
  .add(
    HttpApiEndpoint.post("presign", "/channels/:channelId/uploads", {
      params: { channelId: Uuid },
      query: NO_QUERY,
      payload: Schema.Struct({
        file_name: text(FILE_NAME_MAX),
        mime_type: text(MIME_TYPE_MAX),
        file_size: FileSize,
      }),
      success: Schema.Struct({
        upload_url: Schema.String,
        storage_key: Schema.String,
        expires_at: Schema.String,
      }).pipe(HttpApiSchema.status(201)),
      // 429: the user's upload rate limit, or its budget of uploads not yet
      // attached to a message (config.ts UPLOAD_PENDING_*).
      error: [BadRequest, Forbidden, TooManyRequests],
    }),
  )
  .middleware(Authorization) {}
