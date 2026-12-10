import {
  describe,
  it,
  expect,
  vi,
  beforeEach,
  afterEach,
  type Mock,
} from "vitest";
import {
  createPin,
  updatePin,
  deletePin,
  fetchMorePins,
} from "@/lib/actions/pins";
import { createClient } from "@/lib/supabase/server";
import { revalidatePath } from "next/cache";
import { deleteS3Object, resolvePhotoUrl } from "@/lib/s3-storage";

// mock server-only module
vi.mock("server-only", () => ({}));

// mock s3 helpers
vi.mock("@/lib/s3-storage", () => ({
  resolvePhotoUrl: vi.fn(async (key: string) => `signed:${key}`),
  deleteS3Object: vi.fn(),
}));

// mock supabase server client constructor
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
const mockedCreateClient = vi.mocked(createClient);

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

type MockSupabaseClient = {
  auth: { getUser: Mock };
  storage: { from: Mock; remove: Mock };
  from: Mock;
  insert: Mock;
  update: Mock;
  delete: Mock;
  select: Mock;
  order: Mock;
  or: Mock;
  limit: Mock;
  eq: Mock;
};

const validFields = {
  caption: "Amazing view!",
  location_name: "Golden Gate Park",
  lat: "37.7697",
  lng: "-122.4769",
  visited_at: "2026-01-01",
};

function makeFormData(
  photoKeys: string[] = [],
  fields: Record<string, string> = validFields,
) {
  const formData = new FormData();
  Object.entries(fields).forEach(([k, v]) => formData.append(k, v));
  photoKeys.forEach((key) => formData.append("photo_keys", key));
  return formData;
}

describe("Pins Server Actions", () => {
  let mockSupabase: MockSupabaseClient;
  const mockUser = { id: "user_123", email: "test@example.com" };
  const originalDemoEmail = process.env.DEMO_ACCOUNT_EMAIL;
  const mockDemoEmail = "demo@email.com";

  beforeEach(() => {
    vi.clearAllMocks();

    process.env.DEMO_ACCOUNT_EMAIL = mockDemoEmail;

    mockSupabase = {
      auth: {
        getUser: vi.fn().mockResolvedValue({ data: { user: mockUser } }),
      },
      storage: {
        from: vi.fn().mockReturnThis(),
        remove: vi.fn().mockResolvedValue({ data: [], error: null }),
      },
      from: vi.fn().mockReturnThis(),
      insert: vi.fn().mockReturnThis(),
      update: vi.fn().mockReturnThis(),
      delete: vi.fn().mockReturnThis(),
      select: vi.fn().mockReturnThis(),
      order: vi.fn().mockReturnThis(),
      or: vi.fn().mockReturnThis(),
      limit: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
    };

    mockedCreateClient.mockResolvedValue(
      mockSupabase as unknown as Awaited<ReturnType<typeof createClient>>,
    );
  });

  afterEach(() => {
    process.env.DEMO_ACCOUNT_EMAIL = originalDemoEmail;
  });

  describe("createPin", () => {
    it("returns an error when the authenticated user is a demo user", async () => {
      mockSupabase.auth.getUser.mockResolvedValue({
        data: { user: { id: "demo_123", email: mockDemoEmail } },
      });

      const formData = new FormData();
      const result = await createPin(formData);

      expect(result).toEqual({
        success: false,
        error: "Demo mode is read-only. Sign up to create your own pins.",
      });
    });

    it("returns an error when there is no authenticated user", async () => {
      mockSupabase.auth.getUser.mockResolvedValue({ data: { user: null } });

      const formData = new FormData();
      const result = await createPin(formData);

      expect(result).toEqual({ success: false, error: "Not authenticated." });
      expect(mockSupabase.insert).not.toHaveBeenCalled();
    });

    it("returns an error when no photo_keys presented", async () => {
      const form = makeFormData([]);

      const result = await createPin(form);

      expect(result).toEqual({ success: false, error: "Invalid photos." });
      expect(mockSupabase.insert).not.toHaveBeenCalled();
    });

    it("returns an error when more than 5 photo_keys presented", async () => {
      const form = makeFormData([
        "user_123/test1.jpg",
        "user_123/test2.jpg",
        "user_123/test3.jpg",
        "user_123/test4.jpg",
        "user_123/test5.jpg",
        "user_123/test6.jpg",
      ]);

      const result = await createPin(form);

      expect(result).toEqual({ success: false, error: "Invalid photos." });
      expect(mockSupabase.insert).not.toHaveBeenCalled();
    });

    it("returns an error when photo_keys is from another user", async () => {
      const form = makeFormData(["another_user/test.jpg"]);

      const result = await createPin(form);

      expect(result).toEqual({ success: false, error: "Invalid photos." });
      expect(mockSupabase.insert).not.toHaveBeenCalled();
    });

    it("deletes uploaded S3 files when the insert fails", async () => {
      mockSupabase.insert.mockResolvedValueOnce({
        error: { message: "error" },
      });

      const form = makeFormData(["user_123/test.jpg"]);

      const result = await createPin(form);

      expect(result).toEqual({ success: false, error: "Failed to save data." });
      expect(deleteS3Object).toHaveBeenCalledTimes(1);
      expect(deleteS3Object).toHaveBeenCalledWith("user_123/test.jpg");
      expect(revalidatePath).not.toHaveBeenCalled();
    });

    it("successfully creates a pin when input is fully valid", async () => {
      const form = makeFormData(["user_123/test.jpg"]);

      const result = await createPin(form);

      expect(result).toEqual({ success: true, error: "" });
      expect(mockSupabase.insert).toHaveBeenCalledWith(
        expect.objectContaining({
          user_id: "user_123",
          photo_urls: ["user_123/test.jpg"],
          caption: "Amazing view!",
          location_name: "Golden Gate Park",
          lat: 37.7697,
          lng: -122.4769,
        }),
      );
      expect(revalidatePath).toHaveBeenCalledWith("/map");
    });
  });

  describe("updatePin", () => {
    const validUpdates = {
      caption: "Updated caption",
      location_name: "de Young Museum",
      lat: 37.7714,
      lng: -122.4686,
      visited_at: "2026-06-11",
    };

    it("successfully updates a pin when authenticated", async () => {
      const result = await updatePin("pin_123", validUpdates);

      expect(result).toEqual({ success: true, error: "" });
      expect(mockSupabase.update).toHaveBeenCalledWith(
        expect.objectContaining({
          caption: "Updated caption",
          location_name: "de Young Museum",
          lat: 37.7714,
          lng: -122.4686,
          visited_at: "2026-06-11",
        }),
      );
      expect(revalidatePath).toHaveBeenCalledWith("/map");
    });

    it("returns failure object if the database update fails", async () => {
      mockSupabase.eq.mockImplementation(() => ({
        eq: vi.fn().mockResolvedValue({ error: { message: "Database Down" } }),
      }));

      const result = await updatePin("pin_123", validUpdates);

      expect(result).toEqual({
        success: false,
        error: "Failed to update pin.",
      });
    });
  });

  describe("deletePin", () => {
    it("successfully deletes a pin when authorized", async () => {
      mockSupabase.eq.mockImplementation(() => ({
        eq: vi.fn().mockImplementation(() => ({
          select: vi.fn().mockResolvedValue({
            error: null,
            data: [{ photo_urls: ["user_123/test.jpg"] }],
          }),
        })),
      }));

      mockSupabase.storage.from = vi.fn().mockReturnValue({
        remove: vi.fn().mockResolvedValue({ error: null }),
      });

      const result = await deletePin("pin_123");

      expect(result).toEqual({ success: true, error: "" });
      expect(deleteS3Object).toHaveBeenCalledWith("user_123/test.jpg");
      expect(mockSupabase.delete).toHaveBeenCalled();
      expect(mockSupabase.eq).toHaveBeenCalledWith("id", "pin_123");
      expect(revalidatePath).toHaveBeenCalledWith("/map");
    });
  });

  describe("fetchMorePins", () => {
    const mockPinsData = [
      {
        id: "pin_1",
        created_at: "2026-09-10",
        photo_urls: ["user_123/test1.jpg", "user_123/test2.jpg"],
      },
      {
        id: "pin_2",
        created_at: "2026-09-09",
        photo_urls: ["https://supabase.co/test.jpg"],
      },
    ];

    it("returns signed pins and cursors when hitting the limit", async () => {
      mockSupabase.limit.mockResolvedValue({ data: mockPinsData, error: null });

      const result = await fetchMorePins("pin_0", "2026-09-11", 2);

      expect(result).toEqual({
        success: true,
        data: mockPinsData.map((pin) => ({
          ...pin,
          photo_urls: pin.photo_urls.map((url) => `signed:${url}`),
        })),
        nextCursor: "pin_2",
        nextCreatedAt: "2026-09-09",
        error: "",
      });
    });

    it("signs every photo in every pin", async () => {
      mockSupabase.limit.mockResolvedValue({ data: mockPinsData, error: null });

      await fetchMorePins("pin_0", "2026-09-11", 2);

      expect(resolvePhotoUrl).toHaveBeenCalledTimes(3);
      expect(resolvePhotoUrl).toHaveBeenCalledWith("user_123/test1.jpg");
      expect(resolvePhotoUrl).toHaveBeenCalledWith("user_123/test2.jpg");
      expect(resolvePhotoUrl).toHaveBeenCalledWith(
        "https://supabase.co/test.jpg",
      );
    });

    it("returns null cursors if returned data length is less than the limit", async () => {
      mockSupabase.limit.mockResolvedValue({ data: mockPinsData, error: null });

      const result = await fetchMorePins("pin_0", "2026-09-11", 5);

      expect(result.nextCursor).toBeNull();
      expect(result.nextCreatedAt).toBeNull();
    });

    it("returns an error and signs nothing when the query fails", async () => {
      mockSupabase.limit.mockResolvedValue({
        data: null,
        error: { message: "error" },
      });

      const result = await fetchMorePins("pin_0", "2026-09-11", 5);

      expect(result).toEqual({
        success: false,
        error: "Failed to fetch more pins.",
      });
      expect(resolvePhotoUrl).not.toHaveBeenCalled();
    });
  });
});
