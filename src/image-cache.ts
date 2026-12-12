import { existsSync } from 'node:fs';
import {
  readFile,
  writeFile,
  mkdir,
  access,
  readdir,
  rm,
} from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import type { ImageConfig } from './types.js';
import { processPhoto, IMAGE_PIPELINE_VERSION } from './image-processing.js';
import type { ProcessPhotoResult } from './image-processing.js';

const CACHE_DIR = '.cache';
const CACHE_FILENAME = 'image-cache.json';

interface CacheEntry extends ProcessPhotoResult {
  readonly hash: string;
}

interface CacheManifest {
  readonly entries: Record<string, CacheEntry>;
}

function emptyCacheManifest(): CacheManifest {
  return { entries: {} };
}

async function loadCacheManifest(projectDir: string): Promise<CacheManifest> {
  const cachePath = resolve(projectDir, CACHE_DIR, CACHE_FILENAME);
  try {
    const content = await readFile(cachePath, 'utf-8');
    const parsed: unknown = JSON.parse(content);
    if (typeof parsed === 'object' && parsed !== null && 'entries' in parsed) {
      return parsed as CacheManifest;
    }
    return emptyCacheManifest();
  } catch {
    return emptyCacheManifest();
  }
}

async function saveCacheManifest(
  projectDir: string,
  manifest: CacheManifest,
): Promise<void> {
  const cacheDir = resolve(projectDir, CACHE_DIR);
  await mkdir(cacheDir, { recursive: true });
  const cachePath = resolve(cacheDir, CACHE_FILENAME);
  await writeFile(cachePath, JSON.stringify(manifest, null, 2), 'utf-8');
}

export async function computeFileHash(filePath: string): Promise<string> {
  const content = await readFile(filePath);
  return createHash('sha256').update(content).digest('hex');
}

function computeParamsHash(config: ImageConfig): string {
  const params = JSON.stringify({
    // The pipeline version is part of the key so that changes to the image
    // processing code invalidate the cache, not just changes to config.
    pipeline: IMAGE_PIPELINE_VERSION,
    breakpoints: config.breakpoints,
    webp_quality: config.webp_quality,
    max_dimension: config.max_dimension,
    lightbox_variants: config.lightbox_variants || undefined,
  });
  return createHash('sha256').update(params).digest('hex');
}

function computeCacheKey(fileHash: string, paramsHash: string): string {
  return `${fileHash}:${paramsHash}`;
}

async function outputFilesExist(
  distDir: string,
  entry: CacheEntry,
): Promise<boolean> {
  try {
    for (const variant of entry.variants) {
      await access(resolve(distDir, variant.path.replace(/^\//, '')));
    }
    await access(resolve(distDir, entry.thumbnailPath.replace(/^\//, '')));
    if (entry.lightbox) {
      await access(resolve(distDir, `.${entry.lightbox.mobilePath}`));
      await access(resolve(distDir, `.${entry.lightbox.desktopPath}`));
    }
    return true;
  } catch {
    return false;
  }
}

export interface CachedProcessResult {
  readonly result: ProcessPhotoResult;
  readonly fileHash: string;
  readonly fromCache: boolean;
}

export async function processPhotoWithCache(
  sourcePath: string,
  photoSlug: string,
  gallerySlug: string,
  distDir: string,
  config: ImageConfig,
  manifest: CacheManifest,
): Promise<CachedProcessResult> {
  const fileHash = await computeFileHash(sourcePath);
  const paramsHash = computeParamsHash(config);
  const cacheKey = computeCacheKey(fileHash, paramsHash);

  const cached = manifest.entries[photoSlug];
  if (
    cached &&
    cached.hash === cacheKey &&
    (!config.lightbox_variants || cached.lightbox) &&
    (await outputFilesExist(distDir, cached))
  ) {
    return {
      result: {
        variants: cached.variants,
        thumbnailPath: cached.thumbnailPath,
        lightbox: cached.lightbox,
      },
      fileHash,
      fromCache: true,
    };
  }

  const result = await processPhoto(sourcePath, gallerySlug, distDir, config);

  return { result, fileHash, fromCache: false };
}

/** Keep only the generated WebPs referenced by the current build. */
async function pruneVariants(
  distDir: string,
  subdirectory: 'images' | 'lightbox',
  activePaths: readonly string[],
): Promise<void> {
  const directory = resolve(distDir, 'assets', subdirectory);
  if (!existsSync(directory)) return;
  const active = new Set(
    activePaths.map((path) => resolve(distDir, `.${path}`)),
  );

  for (const gallery of await readdir(directory, { withFileTypes: true })) {
    if (!gallery.isDirectory()) continue;
    const galleryDir = resolve(directory, gallery.name);
    for (const file of await readdir(galleryDir, { withFileTypes: true })) {
      const path = resolve(galleryDir, file.name);
      if (file.isFile() && file.name.endsWith('.webp') && !active.has(path)) {
        await rm(path, { force: true });
      }
    }
  }
}

export async function processAllPhotosWithCache(
  photos: readonly {
    readonly slug: string;
    readonly gallerySlug: string;
    readonly sourcePath: string;
  }[],
  projectDir: string,
  distDir: string,
  config: ImageConfig,
  sourceHashes?: Map<string, string>,
): Promise<Map<string, ProcessPhotoResult>> {
  const manifest = await loadCacheManifest(projectDir);
  const results = new Map<string, ProcessPhotoResult>();
  const newEntries: Record<string, CacheEntry> = { ...manifest.entries };
  let cacheHits = 0;

  for (const photo of photos) {
    const { result, fileHash, fromCache } = await processPhotoWithCache(
      photo.sourcePath,
      photo.slug,
      photo.gallerySlug,
      distDir,
      config,
      manifest,
    );

    sourceHashes?.set(photo.sourcePath, fileHash);
    results.set(photo.slug, result);

    if (fromCache) {
      cacheHits++;
    } else {
      const paramsHash = computeParamsHash(config);
      newEntries[photo.slug] = {
        hash: computeCacheKey(fileHash, paramsHash),
        ...result,
      };
    }
  }

  const newManifest: CacheManifest = { entries: newEntries };
  const generated = [...results.values()];
  await pruneVariants(
    distDir,
    'lightbox',
    generated.flatMap(({ lightbox }) =>
      lightbox ? [lightbox.mobilePath, lightbox.desktopPath] : [],
    ),
  );
  if (config.lightbox_variants) {
    await pruneVariants(
      distDir,
      'images',
      generated.flatMap(({ variants }) => variants.map(({ path }) => path)),
    );
  }
  await saveCacheManifest(projectDir, newManifest);

  if (cacheHits > 0) {
    const total = photos.length;
    console.log(
      `Image cache: ${String(cacheHits)}/${String(total)} photos skipped (unchanged)`,
    );
  }

  return results;
}
