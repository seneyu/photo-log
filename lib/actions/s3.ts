"use server";

import { createClient } from "../supabase/server";
import { isDemoAccount } from "../utils";

import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

const EXTENSIONS: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};

const s3 = new S3Client({
  region: process.env.AWS_REGION!,
  requestChecksumCalculation: "WHEN_REQUIRED",
});

export async function getUploadUrl(contentType: string, size: number) {
  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    console.error("Error in getUploadUrl. No authenticated user.");
    return { success: false, error: "Not authenticated." };
  }

  if (isDemoAccount(user.email)) {
    return {
      success: false,
      error: "Demo mode is read-only. Sign up to create your own pins.",
    };
  }

  if (size <= 0 || size > 2 * 1024 * 1024) {
    return {
      success: false,
      error:
        "Error in getUploadUrl. Size must be greater than 0MB but less than 2MB. Please try again.",
    };
  }

  if (contentType !== "image/jpeg") {
    return {
      success: false,
      error: "Error in getUploadUrl. File needs to be type image/jpeg.",
    };
  }

  const ext = EXTENSIONS[contentType];
  if (!ext) {
    return {
      success: false,
      error:
        "Error in getUploadUrl. Only JPEG, PNG, or WebP images are allowed.",
    };
  }

  const key = `${user.id}/${crypto.randomUUID()}.${ext}`;

  const command = new PutObjectCommand({
    Bucket: process.env.AWS_S3_BUCKET_NAME,
    Key: key,
    ContentType: contentType,
    ContentLength: size,
  });

  const presignedUrl = await getSignedUrl(s3, command, {
    expiresIn: 300, // 5 mins
    signableHeaders: new Set(["content-type"]),
  });

  return { success: true, url: presignedUrl, key: key };
}

export async function getViewUrl(downloadFilePath: string) {
  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    console.error("Error in getViewUrl. No authenticated user.");
    return { success: false, error: "Not authenticated." };
  }

  if (typeof downloadFilePath !== "string") {
    return {
      success: false,
      error: "Error in getViewUrl. Invalid file path.",
    };
  }

  // ownership check
  if (!downloadFilePath.startsWith(`${user.id}/`)) {
    return { success: false, error: "Error in getViewUrl. Unauthorized." };
  }

  const command = new GetObjectCommand({
    Bucket: process.env.AWS_S3_BUCKET_NAME,
    Key: downloadFilePath,
  });

  const presignedUrl = await getSignedUrl(s3, command, { expiresIn: 3600 }); // 1 hr

  return { success: true, url: presignedUrl, key: downloadFilePath };
}
