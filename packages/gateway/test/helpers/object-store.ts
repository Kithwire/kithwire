import {
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { Redacted } from "effect";
import { testConfig } from "./gateway";

// The test bucket read and written directly, as a client never can: what
// storage really holds, and objects no presigned URL would have accepted.
export function createObjectStore() {
  const config = testConfig();
  const client = new S3Client({
    endpoint: config.s3Endpoint,
    region: "us-east-1",
    credentials: {
      accessKeyId: Redacted.value(config.s3AccessKey),
      secretAccessKey: Redacted.value(config.s3SecretKey),
    },
    forcePathStyle: true,
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
  });
  return {
    // The stored object's size, or undefined when there is no such object.
    async size(key: string): Promise<number | undefined> {
      try {
        const object = await client.send(
          new HeadObjectCommand({ Bucket: config.s3Bucket, Key: key }),
        );
        return object.ContentLength;
      } catch (cause) {
        if (cause instanceof Error && cause.name === "NotFound")
          return undefined;
        throw cause;
      }
    },
    // Every key storage holds under `prefix`.
    async keys(prefix: string): Promise<Array<string>> {
      const listed = await client.send(
        new ListObjectsV2Command({ Bucket: config.s3Bucket, Prefix: prefix }),
      );
      return (listed.Contents ?? []).flatMap(({ Key }) =>
        Key === undefined ? [] : [Key],
      );
    },
    async put(key: string, body: string): Promise<void> {
      await client.send(
        new PutObjectCommand({ Bucket: config.s3Bucket, Key: key, Body: body }),
      );
    },
    close(): void {
      client.destroy();
    },
  };
}
