import "server-only";
import { getViewUrl } from "./actions/s3";

export async function resolvePhotoUrl(value: string) {
  if (value.startsWith("http")) return value;

  const result = await getViewUrl(value);

  if (!result.success || !result.url) {
    throw new Error(result.error ?? "Could not get view URL");
  }

  return result.url;
}
