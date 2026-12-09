import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { resolve } from 'node:path';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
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
  beforeAll(async () => {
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

  it('recreates the originals directory so stale files are removed', async () => {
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
    const originals = await publishOriginals([], DIST_DIR, false);
    expect(originals.size).toBe(0);
    await expect(
      readFile(
        resolve(DIST_DIR, 'assets', 'originals', 'gallery', 'plain.jpg'),
      ),
    ).rejects.toThrow();
  });
});
