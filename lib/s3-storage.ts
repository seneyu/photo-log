import "server-only"; // prevent leaks into client-side
import { getViewUrl } from "./actions/s3";
import { DeleteObjectCommand } from "@aws-sdk/client-s3";
import { s3 } from "./s3-client";

export async function resolvePhotoUrl(key: string) {
  if (key.startsWith("http")) return key;

  const result = await getViewUrl(key);

  if (!result.success || !result.url) {
    throw new Error(result.error ?? "Could not get view URL");
  }

  return result.url;
}

export async function deleteS3Object(key: string) {
  const command = new DeleteObjectCommand({
    Bucket: process.env.AWS_S3_BUCKET_NAME,
    Key: key,
  });

  await s3.send(command);
}
