"use client";

import { useState } from "react";
import { createPin } from "@/lib/actions/pins";
import LocationSearchInput from "./location-search-input";
import { X } from "lucide-react";
import imageCompression from "browser-image-compression";
import { getTodaysDate } from "@/lib/utils";
import { MAX_UPLOAD_BYTES } from "@/lib/constants";
import { getUploadUrl } from "@/lib/actions/s3";

export default function PinUploadModal({
  toggleModal,
}: {
  toggleModal: () => void;
}) {
  const [validFiles, setValidFiles] = useState<File[]>([]); // File object has properties name, size, type
  const [errorMessage, setErrorMessage] = useState("");
  const [postErrorMessage, setPostErrorMessage] = useState("");
  const [, setCaption] = useState("");
  const [visitDate, setVisitDate] = useState("");

  const [coordinates, setCoordinates] = useState<{
    lat: number;
    lng: number;
    location_name: string;
  } | null>(null);

  const [isProcessing, setIsProcessing] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const MAX_FILE_SIZE_BYTES = 10 * 1024 * 1024; // max per file 10MB
  const TARGET_FILE_MB = 0.8;
  const COMPRESSION_THRESHOLD_BYTES = TARGET_FILE_MB * 1024 * 1024; // threshold
  const MAX_TOTAL_BYTES = 4 * 1024 * 1024; // under the Vercel's cap ~4.5MB body limit, leaving headroom

  // handle and validate file change
  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const input = e.target;
    const selectedFiles = Array.from(e.target.files ?? []);
    if (selectedFiles.length > 5) {
      setValidFiles([]);
      input.value = "";
      setErrorMessage("Do not select more than 5 images.");
      return;
    }

    setIsProcessing(true);
    const errors: string[] = [];

    const options = {
      maxSizeMB: TARGET_FILE_MB,
      maxWidthOrHeight: 1920,
      useWebWorker: true,
    };

    const processPromises = selectedFiles.map(async (file) => {
      if (!file.type.startsWith("image/")) {
        errors.push(`${file.name} is not an image.`);
        return null;
      }

      if (file.size > MAX_FILE_SIZE_BYTES) {
        errors.push(`${file.name} exceeds 10MB.`);
        return null;
      }

      if (file.size > COMPRESSION_THRESHOLD_BYTES) {
        try {
          const compressedBlob = await imageCompression(file, options);
          return new File([compressedBlob], file.name, {
            type: file.type,
            lastModified: Date.now(),
          });
        } catch (err) {
          console.error("Compression failed: ", file.name, err);
          errors.push(`${file.name} could not be compressed.`);
          return null;
        }
      }

      return file; // small files skip compression
    });

    const processedFiles = await Promise.all(processPromises);
    const approvedFiles = processedFiles.filter((file): file is File => {
      if (file === null) return false;

      if (file.size > MAX_UPLOAD_BYTES) {
        errors.push(`${file.name} is still over 2MB after compression.`);
        return false;
      }

      return true;
    });

    // check the total before putting anything in the state
    const totalSize = approvedFiles.reduce((sum, file) => sum + file.size, 0);
    if (totalSize > MAX_TOTAL_BYTES) {
      errors.push(
        "Photos are too large in total. Try fewer or smaller photos.",
      );
      setValidFiles([]);
      input.value = "";
    } else {
      setValidFiles(approvedFiles);
    }

    setErrorMessage(errors.join(" "));
    setIsProcessing(false);
  };

  const handleSubmit = async (e: React.SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (isProcessing) return;
    setIsSubmitting(true);

    const formData = new FormData(e.currentTarget); // reads current value of every 'name' attribute in <form> element

    // delete uncompressed raw files and manually append optimized file from state container array
    formData.delete("photo_files");

    try {
      for (const file of validFiles) {
        const result = await getUploadUrl(file.type, file.size);

        if (!result.success || !result.url || !result.key) {
          throw new Error(result.error ?? "Could not get upload URL");
        }

        const res = await fetch(result.url, {
          method: "PUT",
          headers: { "Content-Type": file.type },
          body: file,
        });

        if (!res.ok) throw new Error(`S3 upload failed: ${res.status}`);

        formData.append("photo_keys", result.key);
      }

      const { success, error } = await createPin(formData);

      if (success) {
        toggleModal();
        return;
      }
      setPostErrorMessage(error);
    } catch (err) {
      console.error("Pin upload failed: ", err);
      setPostErrorMessage("Upload failed. Please try again.");
    }
    setIsSubmitting(false);
  };

  return (
    <div id="modal">
      {/* modal backdrop */}
      <div
        className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center"
        onClick={toggleModal}
      >
        {/* modal container */}
        <form
          className="w-full max-w-md rounded-xl bg-white px-8 py-4"
          onSubmit={handleSubmit}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="flex items-center justify-between py-4 border-b">
            <h1 className="font-semibold text-lg">Add Pin</h1>
            <span
              onClick={toggleModal}
              className="cursor-pointer text-zinc-400 hover:text-black"
            >
              <X size={20} />
            </span>
          </div>

          <div className="flex flex-col gap-3 py-2">
            <div className="flex flex-col gap-1">
              <label className="text-s font-medium text-zinc-700">
                Photos (Max 10MB per file)
              </label>
              <input
                type="file"
                accept="image/*"
                name="photo_files"
                className="cursor-pointer text-sm text-zinc-500"
                multiple
                required
                disabled={isProcessing}
                onChange={handleFileChange}
              />
              {isProcessing && (
                <p className="text-xs text-blue-500 animate-pulse mt-1">
                  Optimizing dimensions and crunching sizes...
                </p>
              )}
              {errorMessage && (
                <p className="text-sm text-red-500">{errorMessage}</p>
              )}
            </div>
            <div className="flex flex-col gap-1">
              <label className="text-s font-medium text-zinc-700">
                Caption
              </label>
              <input
                type="text"
                name="caption"
                placeholder="e.g. Shot on Portra 400, f/2.8 at golden hour..."
                className="w-full border px-3 py-2 text-sm placeholder:text-zinc-400 focus:outline-none focus:ring-2 focus:ring-zinc-300"
                onChange={(e) => setCaption(e.target.value)}
              />
            </div>
            <LocationSearchInput
              onSelect={({ lat, lng, location_name }) => {
                setCoordinates({ lat, lng, location_name });
              }}
            />
            <input type="hidden" name="lat" value={coordinates?.lat ?? ""} />
            <input type="hidden" name="lng" value={coordinates?.lng ?? ""} />
            <div className="flex flex-col gap-1">
              <label className="text-s font-medium text-zinc-700">
                Visit Date
              </label>
              <input
                type="date"
                name="visited_at"
                max={getTodaysDate()}
                className="w-full border px-3 py-2 text-sm text-zinc-400 focus:outline-none focus:ring-2 focus:ring-zinc-300"
                required
                onChange={(e) => setVisitDate(e.target.value)}
              />
            </div>
          </div>

          <div className="flex justify-end py-5">
            <button
              type="submit"
              className="rounded-full border border-zinc-300 bg-white px-8 py-1.5 text-sm text-zinc-500 cursor-not-allowed enabled:cursor-pointer enabled:border-black enabled:bg-black enabled:text-white enabled:hover:bg-zinc-700"
              disabled={
                !coordinates ||
                !validFiles.length ||
                !visitDate ||
                isProcessing ||
                isSubmitting
              }
            >
              {isSubmitting
                ? "Posting..."
                : isProcessing
                  ? "Processing..."
                  : "Post"}
            </button>
          </div>
          {postErrorMessage && (
            <p className="text-sm text-red-500">{postErrorMessage}</p>
          )}
        </form>
      </div>
    </div>
  );
}
