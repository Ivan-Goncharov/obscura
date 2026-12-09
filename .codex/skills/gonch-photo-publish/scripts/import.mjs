import { createHash, randomUUID } from 'node:crypto';
import { copyFile, lstat, mkdir, readdir, readFile, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { basename, dirname, extname, join, resolve } from 'node:path';

const project = process.cwd();
const source = resolve(process.env.GONCH_PHOTO_SOURCE ?? join(
  homedir(), 'Pictures', 'Lumix', 'Ready', 'Yandex.Disk.localized', 'Special',
));
const config = join(project, 'site', 'config', 'galleries.yaml');
const photos = join(project, 'site', 'content', 'photos');
const extensions = new Set(['.jpg', '.jpeg', '.png', '.tif', '.tiff', '.webp']);
const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const requested = args.filter((arg) => arg !== '--dry-run');

function slugFor(title) {
  const slug = title.normalize('NFKD').replace(/\p{M}/gu, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  return slug || `gallery-${createHash('sha256').update(title.normalize('NFC')).digest('hex').slice(0, 10)}`;
}

async function ifExists(operation) {
  try {
    return await operation();
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

async function replaceFile(destination, write) {
  const temporary = join(dirname(destination), `.${basename(destination)}.${randomUUID()}.tmp`);
  try {
    await write(temporary);
    await rename(temporary, destination);
  } finally {
    await rm(temporary, { force: true });
  }
}

async function run() {
  if (requested.length > 1) throw new Error('Usage: node import.mjs [--dry-run] ["Folder Name"]');
  const { parseDocument } = createRequire(join(project, 'package.json'))('yaml');
  const original = await readFile(config, 'utf8');
  const document = parseDocument(original);
  if (document.errors.length) throw document.errors[0];
  const galleries = document.get('galleries');
  const existing = document.toJS().galleries;
  if (!Array.isArray(existing)) throw new Error('Expected a galleries list in galleries.yaml.');

  const configured = new Set(existing.map((gallery) => gallery.slug));
  const directories = (await readdir(source, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
    .sort((a, b) => a.name.localeCompare(b.name));
  if (requested.length && !directories.some((entry) => entry.name === requested[0])) {
    throw new Error(`Folder not found in Special: ${requested[0]}`);
  }

  const slugs = new Map();
  const plans = [];
  for (const { name: title } of directories) {
    const directory = join(source, title);
    const images = (await readdir(directory, { withFileTypes: true })).filter(
      (entry) => entry.isFile() && !entry.name.startsWith('.') && extensions.has(extname(entry.name).toLowerCase()),
    );
    if (!images.length) continue;
    const slug = slugFor(title);
    if (slugs.has(slug)) throw new Error(`Folders "${slugs.get(slug)}" and "${title}" both map to "${slug}".`);
    slugs.set(slug, title);
    if (requested.length && title !== requested[0]) continue;

    const target = join(photos, slug);
    const targetInfo = await ifExists(() => lstat(target));
    if (targetInfo && !targetInfo.isDirectory()) throw new Error(`Expected a local gallery directory: ${target}`);

    const changes = [];
    for (const { name } of images) {
      const from = join(directory, name);
      const to = join(target, name);
      const info = await stat(from);
      const current = await ifExists(() => lstat(to));
      if (current && !current.isFile()) throw new Error(`Expected a local photo file: ${to}`);
      if (current?.size === info.size && Math.abs(current.mtimeMs - info.mtimeMs) < 1) continue;
      changes.push({ from, to, info });
    }
    plans.push({ title, slug, target, changes, total: images.length, add: !configured.has(slug) });
  }

  if (!plans.length) throw new Error('No folders with supported photos found for this import.');
  for (const { title, slug, changes, total, add } of plans) {
    console.log(`${title} → ${slug}: ${total} photos, ${changes.length} to copy${add ? ', new gallery' : ''}`);
  }
  if (dryRun) return;

  for (const { title, slug, target, changes, add } of plans) {
    await mkdir(target, { recursive: true });
    for (const { from, to, info } of changes) {
      await replaceFile(to, async (temporary) => {
        await copyFile(from, temporary);
        await utimes(temporary, info.atime, info.mtimeMs / 1000);
      });
    }
    if (add) galleries.add({ slug, title, listed: true });
  }
  if (plans.some((plan) => plan.add)) {
    if (await readFile(config, 'utf8') !== original) throw new Error('galleries.yaml changed during import. Rerun to merge with the latest file.');
    await replaceFile(config, (temporary) => writeFile(temporary, document.toString(), 'utf8'));
  }
}

run().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
