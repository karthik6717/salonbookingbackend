import { supabaseAdmin } from '../db/supabase';

/**
 * Supabase Storage for customer-facing service images.
 *
 * The bucket is public-read (service images are shown to anonymous visitors on
 * the landing page) and write-only via short-lived signed upload URLs minted by
 * the admin API, so the service-role key never leaves the backend.
 */
export const SERVICE_IMAGES_BUCKET = 'service-images';

export const IMAGE_MAX_BYTES = 5 * 1024 * 1024; // 5 MB
export const IMAGE_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;

const EXTENSION_BY_MIME: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

/** Ensures the bucket exists. Safe to call repeatedly. */
export async function ensureServiceImagesBucket(): Promise<void> {
  const { data: buckets, error } = await supabaseAdmin.storage.listBuckets();
  if (error) throw new Error(error.message);
  if (buckets?.some((b) => b.name === SERVICE_IMAGES_BUCKET)) return;

  const { error: createError } = await supabaseAdmin.storage.createBucket(SERVICE_IMAGES_BUCKET, {
    public: true,
    fileSizeLimit: IMAGE_MAX_BYTES,
    allowedMimeTypes: [...IMAGE_MIME_TYPES],
  });
  if (createError) throw new Error(createError.message);
}

function slugify(value: string): string {
  return (
    value
      .toLowerCase()
      .replace(/\.[a-z0-9]+$/, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/(^-|-$)/g, '')
      .slice(0, 60) || 'image'
  );
}

/**
 * Builds a collision-free object path:
 *   service-images/{serviceId|unassigned}/{slug}-{random}.{ext}
 */
export function buildServiceImagePath(
  serviceId: string | undefined,
  filename: string,
  contentType: string
): string {
  const ext = EXTENSION_BY_MIME[contentType] ?? 'jpg';
  const unique = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  return `${serviceId || 'unassigned'}/${slugify(filename)}-${unique}.${ext}`;
}

/** Public URL for an object in the service-images bucket. */
export function publicUrlFor(path: string): string {
  const { data } = supabaseAdmin.storage.from(SERVICE_IMAGES_BUCKET).getPublicUrl(path);
  return data.publicUrl;
}

/** Uploads a buffer straight to storage (used by the one-time migration). */
export async function uploadServiceImage(
  path: string,
  body: Buffer,
  contentType: string
): Promise<string> {
  const { error } = await supabaseAdmin.storage
    .from(SERVICE_IMAGES_BUCKET)
    .upload(path, body, { contentType, upsert: true });
  if (error) throw new Error(error.message);
  return publicUrlFor(path);
}

/**
 * Mints a short-lived signed upload URL so the admin browser can PUT the file
 * directly to storage without ever handling the service-role key.
 */
export async function createServiceImageUploadUrl(
  serviceId: string | undefined,
  filename: string,
  contentType: string
) {
  await ensureServiceImagesBucket();
  const path = buildServiceImagePath(serviceId, filename, contentType);
  const { data, error } = await supabaseAdmin.storage
    .from(SERVICE_IMAGES_BUCKET)
    .createSignedUploadUrl(path);
  if (error) throw new Error(error.message);
  return {
    bucket: SERVICE_IMAGES_BUCKET,
    path,
    token: data.token,
    signedUrl: data.signedUrl,
    publicUrl: publicUrlFor(path),
  };
}
