import { randomUUID } from 'node:crypto';
import {
  copyFile,
  lstat,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { basename, dirname, resolve } from 'node:path';
import { computeFileHash } from './image-cache.js';
import type { Photo, PhotoOriginal } from './types.js';

export function originalsDir(distDir: string): string {
  return resolve(distDir, 'assets', 'originals');
}

interface Entry {
  hash: string;
  size: number;
  mtimeMs: number;
}

async function loadEntries(path: string): Promise<Record<string, Entry>> {
  try {
    const manifest = JSON.parse(await readFile(path, 'utf8')) as {
      entries?: Record<string, Entry>;
    };
    return manifest.entries ?? {};
  } catch {
    return {};
  }
}

async function existingFile(path: string) {
  try {
    return await lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

async function atomicWrite(
  path: string,
  write: (temp: string) => Promise<void>,
): Promise<void> {
  const temp = resolve(dirname(path), `.${randomUUID()}.tmp`);
  try {
    await write(temp);
    await rename(temp, path);
  } finally {
    await rm(temp, { force: true });
  }
}

// Inspect the output tree itself so a missing manifest never leaves stale downloads.
async function prune(dir: string, active: Set<string>): Promise<number> {
  let removed = 0;
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = resolve(dir, entry.name);
    if (entry.isDirectory()) {
      removed += await prune(path, active);
      if (active.has(path)) continue;
    } else {
      if (entry.isFile() && active.has(path)) continue;
      removed++;
    }
    await rm(path, { recursive: true, force: true });
  }
  return removed;
}

export async function publishOriginals(
  photos: readonly Photo[],
  distDir: string,
  enabled: boolean,
  sourceHashes?: ReadonlyMap<string, string>,
): Promise<Map<string, PhotoOriginal>> {
  const dir = originalsDir(distDir);
  const cache = resolve(distDir, '..', '.cache', 'originals.json');
  const originals = new Map<string, PhotoOriginal>();
  if (!enabled) {
    await rm(dir, { recursive: true, force: true });
    await rm(cache, { force: true });
    return originals;
  }

  const previous = await loadEntries(cache);
  const entries: Record<string, Entry> = {};
  const active = new Set<string>();
  for (const photo of photos) {
    const gallery = resolve(dir, photo.gallerySlug);
    active.add(gallery);
    active.add(resolve(gallery, basename(photo.sourcePath)));
  }
  if ((await existingFile(dir))?.isSymbolicLink()) await rm(dir);
  await mkdir(dir, { recursive: true });
  const removed = await prune(dir, active);
  let copied = 0;
  let updated = 0;
  let unchanged = 0;
  for (const photo of photos) {
    const name = basename(photo.sourcePath);
    const key = `${photo.gallerySlug}/${name}`;
    const dest = resolve(dir, key);
    try {
      const hash =
        sourceHashes?.get(photo.sourcePath) ??
        (await computeFileHash(photo.sourcePath));
      const cached = previous[key];
      let info = await existingFile(dest);
      const matches =
        info &&
        cached?.hash === hash &&
        cached.size === info.size &&
        cached.mtimeMs === info.mtimeMs;
      if (info && (matches || (await computeFileHash(dest)) === hash)) {
        unchanged++;
      } else {
        await mkdir(dirname(dest), { recursive: true });
        await atomicWrite(dest, (temp) => copyFile(photo.sourcePath, temp));
        if (info) updated++;
        else copied++;
        info = await stat(dest);
      }
      entries[key] = { hash, size: info.size, mtimeMs: info.mtimeMs };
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

  await mkdir(dirname(cache), { recursive: true });
  await atomicWrite(cache, (temp) =>
    writeFile(temp, JSON.stringify({ entries }, null, 2)),
  );
  console.log(
    `Originals: Total ${String(photos.length)}, Copied ${String(copied)}, Updated ${String(updated)}, Unchanged ${String(unchanged)}, Removed ${String(removed)}`,
  );
  return originals;
}
