import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { resolve } from 'node:path';
import { mkdir, readFile, rm, writeFile, stat, utimes } from 'node:fs/promises';
import { publishOriginals } from '../src/originals.js';
import type { Photo } from '../src/types.js';

const WORK_DIR = resolve(import.meta.dirname, 'fixtures', 'originals-work');
const SRC_DIR = resolve(WORK_DIR, 'src');
const DIST_DIR = resolve(WORK_DIR, 'dist');

function photo(sourcePath: string, gallerySlug: string, slug: string): Photo {
  return {
    slug,
    gallerySlug,
    sourcePath,
    metadata: {
      title: '',
      location: '',
      caption: '',
      tags: [],
      license: '',
      photographer: '',
    },
    exif: {},
    variants: [],
    thumbnailPath: '',
  };
}

describe('publishOriginals', () => {
  beforeEach(async () => {
    await rm(WORK_DIR, { recursive: true, force: true });
    await mkdir(SRC_DIR, { recursive: true });
    await writeFile(resolve(SRC_DIR, 'plain.jpg'), Buffer.from([1, 2, 3, 4]));
    await writeFile(
      resolve(SRC_DIR, 'имя фото.jpg'),
      Buffer.from([5, 6, 7, 8, 9]),
    );
  });

  afterAll(async () => {
    await rm(WORK_DIR, { recursive: true, force: true });
  });

  it('copies files byte-for-byte and keeps their original names', async () => {
    const originals = await publishOriginals(
      [
        photo(resolve(SRC_DIR, 'plain.jpg'), 'gallery', 'gallery/plain'),
        photo(resolve(SRC_DIR, 'имя фото.jpg'), 'gallery', 'gallery/имя-фото'),
      ],
      DIST_DIR,
      true,
    );

    const plain = originals.get('gallery/plain');
    expect(plain).toEqual({
      path: '/assets/originals/gallery/plain.jpg',
      name: 'plain.jpg',
    });

    const encoded = originals.get('gallery/имя-фото');
    expect(encoded?.name).toBe('имя фото.jpg');
    expect(encoded?.path).toBe(
      `/assets/originals/gallery/${encodeURIComponent('имя фото.jpg')}`,
    );

    const [copied, source] = await Promise.all([
      readFile(
        resolve(DIST_DIR, 'assets', 'originals', 'gallery', 'plain.jpg'),
      ),
      readFile(resolve(SRC_DIR, 'plain.jpg')),
    ]);
    expect(copied.equals(source)).toBe(true);
  });

  const plain = photo(
    resolve(SRC_DIR, 'plain.jpg'),
    'gallery',
    'gallery/plain',
  );
  const dest = resolve(DIST_DIR, 'assets/originals/gallery/plain.jpg');
  const cache = resolve(WORK_DIR, '.cache/originals.json');
  const sync = () => publishOriginals([plain], DIST_DIR, true);

  it('keeps existing files when adding one and prunes renamed or deleted paths', async () => {
    await sync();
    const first = await stat(dest);
    const extra = photo(resolve(SRC_DIR, 'имя фото.jpg'), 'new', 'new/extra');
    await publishOriginals([plain, extra], DIST_DIR, true);
    expect(await stat(dest)).toMatchObject({
      ino: first.ino,
      mtimeMs: first.mtimeMs,
    });
    const added = resolve(DIST_DIR, 'assets/originals/new/имя фото.jpg');
    expect(await readFile(added)).toEqual(await readFile(extra.sourcePath));
    await publishOriginals(
      [{ ...extra, sourcePath: plain.sourcePath }],
      DIST_DIR,
      true,
    );
    await expect(stat(added)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(stat(resolve(dest, '..'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
    expect(await readFile(resolve(added, '../plain.jpg'))).toEqual(
      await readFile(plain.sourcePath),
    );
  });

  it('replaces same-size changes and repairs missing and damaged copies', async () => {
    await sync();
    await writeFile(plain.sourcePath, 'abcd');
    await sync();
    expect(await readFile(dest, 'utf8')).toBe('abcd');
    await writeFile(dest, 'xxxx');
    await utimes(dest, 1, 1);
    await sync();
    expect(await readFile(dest, 'utf8')).toBe('abcd');
    await rm(dest);
    await sync();
    expect(await readFile(dest, 'utf8')).toBe('abcd');
  });

  it('rechecks identical copies after metadata changes and cache loss or corruption', async () => {
    await sync();
    await utimes(dest, 1, 1);
    const first = await stat(dest);
    for (const change of [
      async () => {},
      () => rm(cache),
      () => writeFile(cache, '{'),
    ]) {
      await change();
      await sync();
      expect(await stat(dest)).toMatchObject({
        ino: first.ino,
        mtimeMs: first.mtimeMs,
      });
      expect(
        JSON.parse(await readFile(cache, 'utf8')).entries['gallery/plain.jpg'],
      ).toMatchObject({ size: 4, mtimeMs: first.mtimeMs });
    }
  });

  it('removes stale files absent from the manifest', async () => {
    await sync();
    await writeFile(
      resolve(DIST_DIR, 'assets', 'originals', 'gallery', 'stale.jpg'),
      Buffer.from([0]),
    );

    const originals = await publishOriginals(
      [photo(resolve(SRC_DIR, 'plain.jpg'), 'gallery', 'gallery/plain')],
      DIST_DIR,
      true,
    );

    expect(originals.size).toBe(1);
    await expect(
      readFile(
        resolve(DIST_DIR, 'assets', 'originals', 'gallery', 'stale.jpg'),
      ),
    ).rejects.toThrow();
  });

  it('removes published originals when publishing is disabled', async () => {
    await sync();
    const originals = await publishOriginals([], DIST_DIR, false);
    await expect(stat(cache)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(originals.size).toBe(0);
    await expect(
      readFile(
        resolve(DIST_DIR, 'assets', 'originals', 'gallery', 'plain.jpg'),
      ),
    ).rejects.toThrow();
  });
});
