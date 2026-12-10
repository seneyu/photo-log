"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "../supabase/server";
import { isDemoAccount } from "../utils";
import { deleteS3Object, resolvePhotoUrl } from "../s3-storage";

export async function createPin(formData: FormData) {
  const photo_urls: string[] = [];

  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    console.error("Error in createPin server action. No authenticated user.");
    return { success: false, error: "Not authenticated." };
  }

  if (isDemoAccount(user.email)) {
    return {
      success: false,
      error: "Demo mode is read-only. Sign up to create your own pins.",
    };
  }

  // process formData
  const caption = formData.get("caption");
  const location_name = formData.get("location_name");
  const latitude = formData.get("lat");
  const longitude = formData.get("lng");
  const visited_at = formData.get("visited_at");
  const photo_keys = formData
    .getAll("photo_keys")
    .filter((k): k is string => typeof k === "string");

  if (
    photo_keys.length < 1 ||
    photo_keys.length > 5 ||
    !photo_keys.every((k) => k.startsWith(`${user.id}/`))
  ) {
    return { success: false, error: "Invalid photos." };
  }

  for (const key of photo_keys) {
    photo_urls.push(key);
  }

  // insert data to pins table
  const { error } = await supabase.from("pins").insert({
    user_id: user?.id,
    photo_urls,
    caption,
    lat: Number(latitude),
    lng: Number(longitude),
    location_name,
    visited_at,
  });

  if (error) {
    console.error(
      "Error in createPin server action. Insert data failed: ",
      error,
    );

    // pin was not saved, cleanup orphan files
    await Promise.allSettled(photo_keys.map((k) => deleteS3Object(k)));

    return { success: false, error: "Failed to save data." };
  }

  // revalidatePath in server actions clears database cache
  // and forces an immediate server-side re-render of the updated path
  revalidatePath("/map");
  return { success: true, error: "" };
}

export async function updatePin(
  pinId: string,
  updates: {
    caption: string;
    location_name: string;
    lat: number;
    lng: number;
    visited_at: string;
  },
) {
  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    console.error("Error in updatePin server action. No authenticated user.");
    return { success: false, error: "Not authenticated." };
  }

  if (isDemoAccount(user.email)) {
    return {
      success: false,
      error: "Demo mode is read-only. Sign up to create your own pins.",
    };
  }

  const { error } = await supabase
    .from("pins")
    .update({
      caption: updates.caption,
      location_name: updates.location_name,
      lat: updates.lat,
      lng: updates.lng,
      visited_at: updates.visited_at,
    })
    .eq("id", pinId)
    .eq("user_id", user.id);

  if (error) {
    console.error("Error in updatePin server action: ", error);
    return { success: false, error: "Failed to update pin." };
  }

  revalidatePath("/map");
  return { success: true, error: "" };
}

export async function deletePin(pinId: string) {
  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    console.error("Error in deletePin server action. No authenticated user.");
    return { success: false, error: "Not authenticated." };
  }

  if (isDemoAccount(user.email)) {
    return {
      success: false,
      error: "Demo mode is read-only. Sign up to create your own pins.",
    };
  }

  // delete the row and return the row's column to get the photo urls
  const { data: deletedPin, error } = await supabase
    .from("pins")
    .delete()
    .eq("id", pinId)
    .eq("user_id", user.id)
    .select("photo_urls"); // pull the photo urls array from the dropped row

  if (error || !deletedPin || deletedPin.length === 0) {
    console.error("Error deleting database record or pin not found: ", error);
    return { success: false, error: "Failed to delete pin." };
  }

  // extract and parse the storage file paths from the public url strings
  const photoUrls: string[] = deletedPin[0].photo_urls || [];

  const s3Keys = photoUrls.filter((key) => !key.startsWith("http"));

  // delete files in supabase storage (old setup)
  const filesToDelete = photoUrls
    .filter((key) => key.startsWith("http"))
    .map((url) => {
      const parts = url.split("photo-uploads/");
      return parts.length > 1
        ? decodeURIComponent(parts[1].split("?")[0])
        : null;
    })
    .filter(Boolean) as string[];

  // purge the physical file frames out of supabase storage bucket
  if (filesToDelete.length > 0) {
    const { data: removed, error: storageError } = await supabase.storage
      .from("photo-uploads")
      .remove(filesToDelete);

    // log as a warning instead of crashing because database row is already gone
    if (storageError || removed?.length !== filesToDelete.length) {
      console.warn("Supabase cleanup failed: ", {
        storageError,
        removed,
        filesToDelete,
      });
    }
  }

  // delete files in s3 (migration)
  const results = await Promise.allSettled(
    s3Keys.map((k) => deleteS3Object(k)),
  );

  results.forEach((res, i) => {
    if (res.status === "rejected") {
      console.warn("S3 cleanup failed: ", s3Keys[i], res.reason);
    }
  });

  revalidatePath("/map");
  return { success: true, error: "" };
}

export async function fetchMorePins(
  nextCursorId: string | null,
  nextCursorCreatedAt: string,
  limit: number,
) {
  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    console.error(
      "Error in fetchMorePins server action. No authenticated user.",
    );
    return { success: false, error: "Not authenticated." };
  }

  // fetches records where created_at is older than the cursor
  // OR where created_at matches the cursor exactly but the id is smaller
  const { data, error } = await supabase
    .from("pins")
    .select("*")
    .eq("user_id", user?.id)
    .order("created_at", { ascending: false })
    .or(
      `created_at.lt.${nextCursorCreatedAt},and(created_at.eq.${nextCursorCreatedAt},id.lt.${nextCursorId})`,
    )
    .limit(limit);

  if (error || !data) {
    console.error("Error in fetchMorePins server action: ", error);
    return { success: false, error: "Failed to fetch more pins." };
  }

  const nextCursor = data.length === limit ? data[data.length - 1].id : null;
  const nextCreatedAt =
    data.length === limit ? data[data.length - 1].created_at : null;

  const signedPins = await Promise.all(
    data.map(async (pin) => ({
      ...pin,
      photo_urls: await Promise.all(
        pin.photo_urls.map((url: string) => resolvePhotoUrl(url)),
      ),
    })),
  );

  return {
    success: true,
    data: signedPins,
    nextCursor,
    nextCreatedAt,
    error: "",
  };
}
