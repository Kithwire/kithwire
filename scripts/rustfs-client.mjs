import {
  CreateBucketCommand,
  HeadBucketCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import {
  gatewayCredential,
  provisionGatewayCredential,
} from "./rustfs-admin.mjs";
import { prepareBucket } from "./rustfs-bucket.mjs";
import { readEnvironment, rustfsConfig } from "./rustfs-config.mjs";

export async function setupRustfs(environment = readEnvironment(), isAlive) {
  const config = rustfsConfig(environment);
  // Refused before anything is created, so a bad setting changes nothing.
  const gateway = gatewayCredential(environment, config);
  const client = new S3Client({
    endpoint: config.endpoint,
    region: config.region,
    forcePathStyle: true,
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
    maxAttempts: 1,
    credentials: {
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
    },
  });
  const send = (command, abortSignal) => client.send(command, { abortSignal });
  try {
    await prepareBucket(
      config,
      {
        head: (Bucket, signal) =>
          send(new HeadBucketCommand({ Bucket }), signal),
        create: (Bucket, signal) =>
          send(new CreateBucketCommand({ Bucket }), signal),
      },
      isAlive,
    );
  } finally {
    client.destroy();
  }
  console.log("Object storage bucket is ready.");
  if (gateway === undefined) return;
  await provisionGatewayCredential(config, gateway);
  console.log(
    `Gateway storage credential ${gateway.accessKey} is limited to bucket ${config.bucket}.`,
  );
}
