import {
  CopyObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import {
  Context,
  Duration,
  Effect,
  Layer,
  Option,
  Redacted,
  Schema,
} from "effect";
import { GatewayConfig } from "../config";
import { servedContentType } from "../validation/upload-policy";

export const PRESIGNED_URL_TTL_SECONDS = 3600;

export class ObjectStorageError extends Schema.TaggedError<ObjectStorageError>()(
  "ObjectStorageError",
  {
    operation: Schema.Literals([
      "presignPut",
      "presignGet",
      "head",
      "copy",
      "remove",
    ]),
    cause: Schema.Defect(),
  },
) {}

// How long a request to storage may take. A link that goes silent must not
// hold a message send, or the transaction cleanup deletes objects in.
export const STORAGE_REQUEST_TIMEOUT = Duration.seconds(5);
// A copy takes as long as its object is large.
export const STORAGE_COPY_TIMEOUT = Duration.seconds(30);
// The most keys storage deletes in one request.
const MAX_KEYS_PER_DELETE = 1000;

const statusOf = (cause: unknown): number | undefined =>
  typeof cause === "object" &&
  cause !== null &&
  "$metadata" in cause &&
  typeof cause.$metadata === "object" &&
  cause.$metadata !== null &&
  "httpStatusCode" in cause.$metadata &&
  typeof cause.$metadata.httpStatusCode === "number"
    ? cause.$metadata.httpStatusCode
    : undefined;

// What S3 answers a HEAD of a key it holds no object for.
const isMissingObject = (cause: unknown): boolean => statusOf(cause) === 404;

// What S3 answers a copy whose source is no longer the object its condition
// names: written again since (412), or deleted (NoSuchKey; a missing bucket
// is a failure, not a changed object).
const isChangedSource = (cause: unknown): boolean =>
  statusOf(cause) === 412 ||
  (cause instanceof Error && cause.name === "NoSuchKey");

const request = <A>(
  operation: ObjectStorageError["operation"],
  send: (abortSignal: AbortSignal) => Promise<A>,
  duration: Duration.Duration = STORAGE_REQUEST_TIMEOUT,
) =>
  Effect.tryPromise({
    try: send,
    catch: (cause) => new ObjectStorageError({ operation, cause }),
  }).pipe(
    Effect.timeoutOrElse({
      duration,
      orElse: () =>
        Effect.fail(
          new ObjectStorageError({
            operation,
            cause: new Error("Object storage request timed out"),
          }),
        ),
    }),
  );

// What storage holds at a key: its length, and the ETag that changes when
// the key is written again.
export interface StoredObject {
  readonly size: number;
  readonly etag: string;
}

// One object copied to another key of the bucket, as long as it still is the
// object `etag` names.
export interface ObjectCopy {
  readonly from: string;
  readonly etag: string;
  readonly to: string;
  // The type the copy is stored with, whatever its source declared.
  readonly contentType: string;
}

const copySource = (bucket: string, key: string) =>
  [bucket, ...key.split("/")].map(encodeURIComponent).join("/");

// Deletes objects, as many per request as storage takes, and answers the
// keys it refused.
const removeObjects = (client: S3Client, bucket: string) =>
  Effect.fn("ObjectStorage.remove")(function* (keys: ReadonlyArray<string>) {
    const refused: Array<string> = [];
    for (let from = 0; from < keys.length; from += MAX_KEYS_PER_DELETE) {
      const deleted = yield* request("remove", (abortSignal) =>
        client.send(
          new DeleteObjectsCommand({
            Bucket: bucket,
            Delete: {
              Objects: keys
                .slice(from, from + MAX_KEYS_PER_DELETE)
                .map((Key) => ({ Key })),
              Quiet: true,
            },
          }),
          { abortSignal },
        ),
      );
      for (const error of deleted.Errors ?? []) {
        // A refusal that names no key cannot be retried key by key.
        if (error.Key === undefined)
          return yield* new ObjectStorageError({
            operation: "remove",
            cause: new Error(
              `Object storage refused a deletion: ${error.Code ?? "unknown"}`,
            ),
          });
        refused.push(error.Key);
      }
    }
    return refused;
  });

// The calls that reach storage, each bounded by a timeout.
const storedObjects = (client: S3Client, bucket: string) => ({
  head: Effect.fn("ObjectStorage.head")(function* (key: string) {
    return yield* request("head", (abortSignal) =>
      client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }), {
        abortSignal,
      }),
    ).pipe(
      // Storage always reports a stored object's length and ETag; an answer
      // without them matches no reservation, which is never empty, and no
      // copy's condition.
      Effect.map((object) =>
        Option.some<StoredObject>({
          size: object.ContentLength ?? 0,
          etag: object.ETag ?? "",
        }),
      ),
      Effect.catchIf(
        (error) => isMissingObject(error.cause),
        () => Effect.succeed(Option.none<StoredObject>()),
      ),
    );
  }),
  copy: Effect.fn("ObjectStorage.copy")(function* (copy: ObjectCopy) {
    return yield* request(
      "copy",
      (abortSignal) =>
        client.send(
          new CopyObjectCommand({
            Bucket: bucket,
            Key: copy.to,
            CopySource: copySource(bucket, copy.from),
            CopySourceIfMatch: copy.etag,
            MetadataDirective: "REPLACE",
            ContentType: copy.contentType,
          }),
          { abortSignal },
        ),
      STORAGE_COPY_TIMEOUT,
    ).pipe(
      Effect.as(true),
      Effect.catchIf(
        (error) => isChangedSource(error.cause),
        () => Effect.succeed(false),
      ),
    );
  }),
  remove: removeObjects(client, bucket),
});

// A client of the bucket's storage at `endpoint`, closed with its scope.
const storageClient = (
  config: typeof GatewayConfig.Service,
  endpoint: string,
) =>
  Effect.acquireRelease(
    Effect.sync(
      () =>
        new S3Client({
          endpoint,
          region: "us-east-1",
          credentials: {
            accessKeyId: Redacted.value(config.s3AccessKey),
            secretAccessKey: Redacted.value(config.s3SecretKey),
          },
          forcePathStyle: true,
          requestChecksumCalculation: "WHEN_REQUIRED",
          responseChecksumValidation: "WHEN_REQUIRED",
        }),
    ),
    (created) => Effect.sync(() => created.destroy()),
  );

// Presigning is local HMAC work, so a failure means broken storage
// configuration: a defect (500 on REST, 5000 on WS), not something callers
// handle. `head`, `copy` and `remove` call storage, which may be unreachable:
// their callers decide what that means.
export class ObjectStorage extends Context.Service<
  ObjectStorage,
  {
    // The object stored at `key`, or none when storage holds no such object.
    head(
      key: string,
    ): Effect.Effect<Option.Option<StoredObject>, ObjectStorageError>;
    // Copies an object inside the bucket. False, and nothing copied, when the
    // source is no longer the object the copy names: a write that lands
    // between a `head` and its copy is never what gets copied.
    copy(copy: ObjectCopy): Effect.Effect<boolean, ObjectStorageError>;
    // Deletes the objects at `keys` and answers the keys storage refused to
    // delete. A key without an object is not a refusal; storage that cannot
    // be asked fails.
    remove(
      keys: ReadonlyArray<string>,
    ): Effect.Effect<ReadonlyArray<string>, ObjectStorageError>;
    presignPut(
      key: string,
      contentType: string,
      contentLength: number,
    ): Effect.Effect<string>;
    // Valid for PRESIGNED_URL_TTL_SECONDS unless `expiresIn` says otherwise.
    presignGet(key: string, expiresIn?: number): Effect.Effect<string>;
  }
>()("@kithwire/gateway/s3/ObjectStorage") {
  static readonly layer = Layer.effect(
    ObjectStorage,
    Effect.gen(function* () {
      const config = yield* GatewayConfig;
      // Signs the URLs clients are given for the origin they reach storage
      // at (S3_PUBLIC_ENDPOINT): SigV4 covers the Host header, so a URL
      // signed for S3_ENDPOINT is refused at another address. It sends
      // nothing itself.
      const presigner = yield* storageClient(config, config.s3PublicEndpoint);
      // Sends the gateway's own requests (HEAD, copy, delete) to the endpoint
      // the gateway reaches storage at (S3_ENDPOINT).
      const internal = yield* storageClient(config, config.s3Endpoint);

      const presign = (
        operation: ObjectStorageError["operation"],
        command: PutObjectCommand | GetObjectCommand,
        expiresIn = PRESIGNED_URL_TTL_SECONDS,
      ) =>
        Effect.tryPromise({
          try: () => getSignedUrl(presigner, command, { expiresIn }),
          catch: (cause) => new ObjectStorageError({ operation, cause }),
        });

      // Content-Length is a signed header, so storage refuses a body of any
      // other size than the one the upload was granted for.
      const presignPut = Effect.fn("ObjectStorage.presignPut")(function* (
        key: string,
        contentType: string,
        contentLength: number,
      ) {
        return yield* presign(
          "presignPut",
          new PutObjectCommand({
            Bucket: config.s3Bucket,
            Key: key,
            ContentType: contentType,
            ContentLength: contentLength,
          }),
        );
      }, Effect.orDie);

      const presignGet = Effect.fn("ObjectStorage.presignGet")(function* (
        key: string,
        expiresIn?: number,
      ) {
        return yield* presign(
          "presignGet",
          new GetObjectCommand({
            Bucket: config.s3Bucket,
            Key: key,
            ResponseContentType: servedContentType(key),
          }),
          expiresIn,
        );
      }, Effect.orDie);

      return ObjectStorage.of({
        presignPut,
        presignGet,
        ...storedObjects(internal, config.s3Bucket),
      });
    }),
  );
}
