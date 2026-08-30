/**
 * One-time migration: local `images/` -> Supabase Storage -> services.image_url
 *
 *   npm run migrate:images -- --dry-run   # report only, writes nothing
 *   npm run migrate:images                # upload + update services
 *
 * Non-destructive: local files are never deleted or modified, and existing
 * storage objects are only overwritten at the same generated path.
 */
import path from 'node:path';
import fs from 'node:fs/promises';
import sharp from 'sharp';
import { supabaseAdmin } from '../db/supabase';
import {
  ensureServiceImagesBucket,
  buildServiceImagePath,
  uploadServiceImage,
} from '../services/storage.service';

/**
 * Service name -> local file in `images/`.
 * Only unambiguous matches are listed; services absent from this map keep their
 * current image_url and fall back to the frontend placeholder.
 */
const IMAGE_BY_SERVICE_NAME: Record<string, string> = {
  'Beard Trim': 'BeardTrim.png',
  Haircut: 'HairCut.jpg',
  'Hair Color': 'Haircolor.png',
};

const IMAGES_DIR = path.resolve(__dirname, '../../images');
const MAX_WIDTH = 1200;
const WEBP_QUALITY = 82;

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  console.log(dryRun ? 'DRY RUN — nothing will be written\n' : 'Migrating service images\n');

  const { data: services, error } = await supabaseAdmin
    .from('services')
    .select('id, name, image_url')
    .order('name');
  if (error) throw new Error(error.message);
  if (!services?.length) {
    console.log('No services found.');
    return;
  }

  if (!dryRun) await ensureServiceImagesBucket();

  let ok = 0;
  let skipped = 0;
  let failed = 0;

  for (const service of services) {
    const filename = IMAGE_BY_SERVICE_NAME[service.name];
    if (!filename) {
      console.log(`- SKIP  ${service.name} — no image mapped`);
      skipped += 1;
      continue;
    }

    try {
      const source = path.join(IMAGES_DIR, filename);
      const original = await fs.readFile(source);

      // Downscale to display size; WebP keeps these well under the 5 MB cap.
      const resized = await sharp(original)
        .rotate()
        .resize({ width: MAX_WIDTH, withoutEnlargement: true })
        .webp({ quality: WEBP_QUALITY })
        .toBuffer();

      const kb = (n: number) => `${Math.round(n / 1024)} KB`;
      const objectPath = buildServiceImagePath(service.id, filename, 'image/webp');

      if (dryRun) {
        console.log(
          `- WOULD ${service.name} <- ${filename} (${kb(original.length)} -> ${kb(resized.length)}) => ${objectPath}`
        );
        ok += 1;
        continue;
      }

      const publicUrl = await uploadServiceImage(objectPath, resized, 'image/webp');
      const { error: updateError } = await supabaseAdmin
        .from('services')
        .update({ image_url: publicUrl })
        .eq('id', service.id);
      if (updateError) throw new Error(updateError.message);

      console.log(`- OK    ${service.name} <- ${filename} (${kb(original.length)} -> ${kb(resized.length)})`);
      ok += 1;
    } catch (e) {
      console.error(`- FAIL  ${service.name} — ${(e as Error).message}`);
      failed += 1;
    }
  }

  console.log(`\nDone. ok=${ok} skipped=${skipped} failed=${failed}`);
  if (failed > 0) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
