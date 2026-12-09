import { cp, mkdir, rm } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import type { Photo, PhotoOriginal } from './types.js';

/** Directory that holds published original files inside dist/. */
export function originalsDir(distDir: string): string {
  return resolve(distDir, 'assets', 'originals');
}

/**
 * Copy full-size source files to dist/assets/originals/<gallery>/<name>.
 *
 * The output directory is always recreated so photos removed, renamed, or
 * unpublished never survive into the next build. Returns a map from photo
 * slug to its public original descriptor; empty when publishing is disabled.
 */
export async function publishOriginals(
  photos: readonly Photo[],
  distDir: string,
  enabled: boolean,
): Promise<Map<string, PhotoOriginal>> {
  const dir = originalsDir(distDir);
  await rm(dir, { recursive: true, force: true });

  const originals = new Map<string, PhotoOriginal>();
  if (!enabled) return originals;

  for (const photo of photos) {
    const name = basename(photo.sourcePath);
    const galleryDir = resolve(dir, photo.gallerySlug);
    const dest = resolve(galleryDir, name);

    await mkdir(galleryDir, { recursive: true });
    try {
      // Byte-for-byte copy: keeps the file name, case, extension, and EXIF.
      await cp(photo.sourcePath, dest);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(
        `Failed to publish original "${name}" from ${photo.sourcePath}: ${reason}`,
        { cause: error },
      );
    }

    originals.set(photo.slug, {
      path: `/assets/originals/${encodeURIComponent(photo.gallerySlug)}/${encodeURIComponent(name)}`,
      name,
    });
  }

  return originals;
}
