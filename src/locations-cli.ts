import { randomUUID } from 'node:crypto';
import {
  link,
  readFile,
  readdir,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { isMap, isScalar, parseDocument } from 'yaml';
import { loadGalleryConfig } from './config.js';
import { readExif } from './exif.js';
import { coordinates, loadGeocoder } from './geonames.js';
import type { Coordinates } from './geonames.js';
import {
  formatPhotoSidecar,
  isPhotoFile,
  sidecarPathForPhoto,
} from './sidecar.js';
import type { ExifData, GalleryEntry } from './types.js';

interface Sidecar {
  readonly content: string;
  readonly document: ReturnType<typeof parseDocument>;
}

interface Candidate {
  readonly photoPath: string;
  readonly sidecarPath: string;
  readonly sidecar?: Sidecar;
  readonly exif?: ExifData;
}

interface CoordinateGroup {
  readonly point: Coordinates;
  readonly photos: Candidate[];
}

async function readIfPresent(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return undefined;
  }
}

async function readSidecar(path: string): Promise<Sidecar | undefined> {
  const content = await readIfPresent(path);
  if (content === undefined) return undefined;
  const document = parseDocument(content);
  if (
    document.errors.length > 0 ||
    (document.contents !== null && !isMap(document.contents))
  ) {
    throw new Error(`Invalid sidecar YAML: ${path}`);
  }
  return { content, document };
}

function formatUpdatedSidecar(sidecar: Sidecar, location: string): string {
  const { content, document } = sidecar;
  const current: unknown = document.get('location', true);
  if (
    isScalar(current) &&
    current.range &&
    !current.tag &&
    !current.anchor &&
    current.type !== 'BLOCK_LITERAL' &&
    current.type !== 'BLOCK_FOLDED'
  ) {
    const [start, end] = current.range;
    const leadingSpace = content[start - 1] === ':' ? ' ' : '';
    const trailingSpace = content[end] === '#' ? ' ' : '';
    return (
      content.slice(0, start) +
      leadingSpace +
      JSON.stringify(location) +
      trailingSpace +
      content.slice(end)
    );
  }
  document.set('location', location);
  return document.toString({ nullStr: '', lineWidth: 0 });
}

async function writeLocation(
  candidate: Candidate,
  location: string,
): Promise<boolean> {
  const path = candidate.sidecarPath;
  const sidecar = candidate.sidecar;
  const output = sidecar
    ? formatUpdatedSidecar(sidecar, location)
    : formatPhotoSidecar(candidate.exif ?? {}, location);
  const temporary = join(
    dirname(path),
    `.${basename(path)}.${randomUUID()}.tmp`,
  );
  try {
    await writeFile(temporary, output, { flag: 'wx' });
    if (sidecar) {
      if ((await readIfPresent(path)) !== sidecar.content) return false;
      await rename(temporary, path);
    } else {
      try {
        await link(temporary, path);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false;
        throw error;
      }
    }
    return true;
  } finally {
    await rm(temporary, { force: true });
  }
}

async function listPhotoPaths(galleryDir: string): Promise<string[]> {
  try {
    const entries = await readdir(galleryDir, { withFileTypes: true });
    return entries
      .filter(
        (entry) =>
          entry.isFile() &&
          !entry.name.startsWith('.') &&
          isPhotoFile(entry.name),
      )
      .map((entry) => join(galleryDir, entry.name))
      .sort();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    console.warn(
      `Skipping missing gallery folder: ${relative(process.cwd(), galleryDir)}.`,
    );
    return [];
  }
}

async function collectCandidates(
  projectRoot: string,
  selected: readonly GalleryEntry[],
) {
  const groups = new Map<string, CoordinateGroup>();
  const seenSidecarPaths = new Set<string>();
  let named = 0;
  let skipped = 0;
  for (const gallery of selected) {
    const directory = resolve(
      projectRoot,
      'site',
      'content',
      'photos',
      gallery.slug,
    );
    for (const photoPath of await listPhotoPaths(directory)) {
      const label = relative(projectRoot, photoPath);
      const sidecarPath = sidecarPathForPhoto(photoPath);
      if (seenSidecarPaths.has(sidecarPath)) {
        throw new Error(
          `More than one photo uses ${relative(projectRoot, sidecarPath)}.`,
        );
      }
      seenSidecarPaths.add(sidecarPath);
      const sidecar = await readSidecar(sidecarPath);
      const metadata = sidecar?.document.toJS() as
        | Record<string, unknown>
        | null
        | undefined;
      const current = metadata?.['location'];
      if (typeof current === 'string' && current.trim()) {
        named++;
        continue;
      }
      if (current != null && typeof current !== 'string') {
        console.warn(`Skipping ${label}: location is not a string.`);
        skipped++;
        continue;
      }
      const locationNode: unknown = sidecar?.document.get('location', true);
      if (isScalar(locationNode) && (locationNode.tag || locationNode.anchor)) {
        console.warn(
          `Skipping ${label}: location has an explicit YAML tag or anchor.`,
        );
        skipped++;
        continue;
      }
      let point = coordinates(metadata?.['gps_lat'], metadata?.['gps_lon']);
      let exif: ExifData | undefined;
      if (!point) {
        exif = (await readExif(photoPath)).data;
        point = coordinates(exif.gps_lat, exif.gps_lon);
      }
      if (!point) {
        console.warn(`Skipping ${label}: no valid GPS coordinates.`);
        skipped++;
        continue;
      }
      const candidate = {
        photoPath,
        sidecarPath,
        ...(sidecar && { sidecar }),
        ...(exif && { exif }),
      };
      const key = `${String(point.lat)},${String(point.lon)}`;
      const group = groups.get(key);
      if (group) group.photos.push(candidate);
      else groups.set(key, { point, photos: [candidate] });
    }
  }
  return { groups, named, skipped };
}

async function fillLocations(
  projectRoot: string,
  groups: ReadonlyMap<string, CoordinateGroup>,
  apply: boolean,
  citiesFile?: string,
) {
  let changed = 0;
  let skipped = 0;
  if (groups.size === 0) return { changed, skipped };
  const lookup = await loadGeocoder(projectRoot, citiesFile);
  for (const { point, photos } of groups.values()) {
    const nearby = lookup(point);
    const names = photos.map((photo) => relative(projectRoot, photo.photoPath));
    const label = `${String(point.lat)}, ${String(point.lon)} (${String(photos.length)} photo(s))`;
    if (!nearby) {
      console.warn(
        `Skipping ${label}: no GeoNames settlement within 20 km.\n  ${names.join('\n  ')}`,
      );
      skipped += photos.length;
      continue;
    }
    console.log(
      `${label} → ${nearby.location} (${nearby.distanceKm.toFixed(1)} km away)\n  ${names.join('\n  ')}`,
    );
    for (const photo of photos) {
      if (!apply || (await writeLocation(photo, nearby.location))) {
        changed++;
      } else {
        console.warn(
          `Skipping ${relative(projectRoot, photo.photoPath)}: the YAML changed during the run.`,
        );
        skipped++;
      }
    }
  }
  return { changed, skipped };
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      apply: { type: 'boolean', default: false },
      cities: { type: 'string' },
      help: { type: 'boolean' },
    },
  });
  const usage =
    'Usage: npm run locations -- [gallery-slug] [--apply] [--cities PATH]';
  if (values.help) {
    console.log(usage);
    return;
  }
  if (positionals.length > 1) throw new Error(usage);
  const projectRoot = process.cwd();
  const { galleries } = await loadGalleryConfig(projectRoot);
  const slug = positionals[0];
  const selected =
    slug === undefined
      ? galleries
      : galleries.filter((gallery) => gallery.slug === slug);
  if (selected.length === 0) {
    throw new Error(
      slug ? `Unknown gallery: ${slug}` : 'No galleries configured.',
    );
  }
  const candidates = await collectCandidates(projectRoot, selected);
  const { changed, skipped } = await fillLocations(
    projectRoot,
    candidates.groups,
    values.apply,
    values.cities,
  );
  console.log(
    `${values.apply ? 'Updated' : 'Would update'} ${String(changed)} YAML file(s). Already named: ${String(candidates.named)}. Skipped: ${String(candidates.skipped + skipped)}.`,
  );
  if (!values.apply && changed > 0)
    console.log('Run again with --apply to write these locations.');
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
