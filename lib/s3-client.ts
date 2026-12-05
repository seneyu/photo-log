import "server-only"; // prevent leaks into client-side
import { S3Client } from "@aws-sdk/client-s3";

export const s3 = new S3Client({
  region: process.env.AWS_REGION!,
  requestChecksumCalculation: "WHEN_REQUIRED",
});
