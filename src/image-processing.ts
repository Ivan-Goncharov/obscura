import { mkdir } from 'node:fs/promises';
import { resolve, basename, extname } from 'node:path';
import sharp from 'sharp';
import type {
  ImageConfig,
  ImageVariant,
  LightboxVariants,
  Photo,
} from './types.js';

const THUMBNAIL_WIDTH = 400;

/**
 * Version of the image-processing logic itself.
 *
 * The image cache keys entries on the source bytes and the config parameters,
 * neither of which changes when this file does. Bump this whenever a change
 * here alters the variants a given source produces, so existing caches
 * invalidate instead of quietly serving stale output.
 */
export const IMAGE_PIPELINE_VERSION = 4;

/**
 * Scale a source down so its longest side fits within `maxDimension`.
 * Never enlarges: a source already inside the box is returned unchanged.
 */
export function effectiveSize(
  sourceWidth: number,
  sourceHeight: number,
  maxDimension: number,
): { readonly width: number; readonly height: number } {
  const longest = Math.max(sourceWidth, sourceHeight);
  if (longest <= 0) return { width: 0, height: 0 };

  const scale = Math.min(1, maxDimension / longest);
  return {
    width: Math.round(sourceWidth * scale),
    height: Math.round(sourceHeight * scale),
  };
}

function outputDir(distDir: string, gallerySlug: string): string {
  return resolve(distDir, 'assets', 'images', gallerySlug);
}

function variantFilename(photoBasename: string, width: number): string {
  return `${photoBasename}-${String(width)}w.webp`;
}

function thumbnailFilename(photoBasename: string): string {
  return `${photoBasename}-thumb.webp`;
}

async function ensureDir(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true });
}

export interface ProcessPhotoResult {
  readonly variants: readonly ImageVariant[];
  readonly thumbnailPath: string;
  readonly lightbox?: LightboxVariants | undefined;
}

async function processLightboxVariants(
  sourcePath: string,
  gallerySlug: string,
  distDir: string,
  photoBase: string,
  maxDimension: number,
): Promise<LightboxVariants> {
  const directory = resolve(distDir, 'assets', 'lightbox', gallerySlug);
  await mkdir(directory, { recursive: true });

  const mobile = `${photoBase}-mobile.webp`;
  const desktop = `${photoBase}-lossless.webp`;
  const image = sharp(sourcePath)
    .autoOrient()
    .resize(maxDimension, maxDimension, {
      fit: 'inside',
      withoutEnlargement: true,
    });
  const [info] = await Promise.all([
    image
      .clone()
      .webp({ quality: 95, smartSubsample: true })
      .toFile(resolve(directory, mobile)),
    image.webp({ lossless: true }).toFile(resolve(directory, desktop)),
  ]);

  return {
    width: info.width,
    height: info.height,
    mobilePath: `/assets/lightbox/${gallerySlug}/${mobile}`,
    desktopPath: `/assets/lightbox/${gallerySlug}/${desktop}`,
  };
}

export async function processPhoto(
  sourcePath: string,
  gallerySlug: string,
  distDir: string,
  config: ImageConfig,
): Promise<ProcessPhotoResult> {
  const photoBase = basename(sourcePath, extname(sourcePath));
  const outDir = outputDir(distDir, gallerySlug);
  await ensureDir(outDir);

  const image = sharp(sourcePath);
  const metadata = await image.metadata();
  const { width: sourceWidth, height: sourceHeight } = metadata.autoOrient;

  // Apply the longest-side cap once, up front. Everything downstream works
  // from this effective size, so no individual variant can exceed the cap and
  // breakpoints keep their plain width semantics.
  const effective = effectiveSize(
    sourceWidth,
    sourceHeight,
    config.max_dimension,
  );
  const effectiveWidth = effective.width;

  const variants: ImageVariant[] = [];

  for (const breakpoint of config.breakpoints) {
    // Skip breakpoints larger than the (capped) source image
    if (breakpoint > effectiveWidth && effectiveWidth > 0) {
      continue;
    }

    const filename = variantFilename(photoBase, breakpoint);
    const outPath = resolve(outDir, filename);

    const info = await sharp(sourcePath)
      .autoOrient()
      .resize(breakpoint, undefined, { withoutEnlargement: true })
      .webp({ quality: config.webp_quality })
      .toFile(outPath);

    variants.push({
      width: info.width,
      height: info.height,
      path: `/assets/images/${gallerySlug}/${filename}`,
    });
  }

  // With dedicated lightbox images, only add a native preview if none of the
  // configured widths fit the source. Otherwise preserve the full-size variant.
  const maxGeneratedWidth =
    variants.length > 0 ? Math.max(...variants.map((v) => v.width)) : 0;

  if (maxGeneratedWidth === 0 && effectiveWidth > 0) {
    console.warn(
      `Warning: ${basename(sourcePath)} is only ${String(sourceWidth)}x${String(sourceHeight)}, ` +
        `smaller than the smallest breakpoint (${String(Math.min(...config.breakpoints))}px). ` +
        `It will be served at its native size.`,
    );
  }

  if (
    effectiveWidth > maxGeneratedWidth &&
    (!config.lightbox_variants || maxGeneratedWidth === 0)
  ) {
    const filename = variantFilename(photoBase, effectiveWidth);
    const outPath = resolve(outDir, filename);

    const info = await sharp(sourcePath)
      .autoOrient()
      .resize(effectiveWidth, undefined, { withoutEnlargement: true })
      .webp({ quality: config.webp_quality })
      .toFile(outPath);

    variants.push({
      width: info.width,
      height: info.height,
      path: `/assets/images/${gallerySlug}/${filename}`,
    });
  }

  if (config.lightbox_variants) {
    const lightbox = await processLightboxVariants(
      sourcePath,
      gallerySlug,
      distDir,
      photoBase,
      config.max_dimension,
    );
    const smallest = variants.reduce<ImageVariant | undefined>(
      (current, variant) =>
        !current || variant.width < current.width ? variant : current,
      undefined,
    );
    return {
      variants,
      thumbnailPath: smallest?.path ?? lightbox.mobilePath,
      lightbox,
    };
  }

  // Generate thumbnail
  const thumbFilename = thumbnailFilename(photoBase);
  const thumbPath = resolve(outDir, thumbFilename);

  await sharp(sourcePath)
    .autoOrient()
    .resize(THUMBNAIL_WIDTH, undefined, { withoutEnlargement: true })
    .webp({ quality: config.webp_quality })
    .toFile(thumbPath);

  const thumbnailWebPath = `/assets/images/${gallerySlug}/${thumbFilename}`;

  return { variants, thumbnailPath: thumbnailWebPath };
}

export async function processAllPhotos(
  galleries: readonly Photo[][],
  gallerySlugs: readonly string[],
  distDir: string,
  config: ImageConfig,
): Promise<Map<string, ProcessPhotoResult>> {
  const results = new Map<string, ProcessPhotoResult>();

  for (let i = 0; i < galleries.length; i++) {
    const photos = galleries[i];
    const gallerySlug = gallerySlugs[i];
    if (!photos || !gallerySlug) continue;

    for (const photo of photos) {
      const result = await processPhoto(
        photo.sourcePath,
        gallerySlug,
        distDir,
        config,
      );
      results.set(photo.slug, result);
    }
  }

  return results;
}
