import { readdir, readFile, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';

// Next.js 16.5 reads lastModified from FETCH JSON, falling back to mtime
// for older entries. Validate all six before changing either timestamp.
// Fail on a changed cache format instead of silently skipping expiry coverage.
export async function setHomeCacheAge(seconds: number, directory = '.next/cache/fetch-cache') {
  if (!Number.isFinite(seconds) || seconds < 0) throw new Error('Cache age must be a finite non-negative number');
  const files = await readdir(directory, { withFileTypes: true });
  if (files.length !== 6 || files.some((file) => !file.isFile())) {
    throw new Error(`Expected the six home cache entries, found ${files.length}`);
  }
  const paths = files.map((file) => path.join(directory, file.name));
  const entries = await Promise.all(paths.map(async file => {
    const entry: unknown = JSON.parse(await readFile(file, 'utf8'));
    if (!entry || typeof entry !== 'object' || !('kind' in entry) || entry.kind !== 'FETCH'
      || !('revalidate' in entry) || entry.revalidate !== 60
      || ('lastModified' in entry && !Number.isFinite(entry.lastModified))) {
      throw new Error('Expected a Next.js FETCH cache entry with the production 60-second TTL');
    }
    return { file, entry };
  }));
  const now = new Date();
  const modified = new Date(now.getTime() - seconds * 1000);
  await Promise.all(entries.map(async ({ file, entry }) => {
    if ('lastModified' in entry) {
      await writeFile(file, JSON.stringify({ ...entry, lastModified: modified.getTime() }));
    } else {
      await utimes(file, now, modified);
    }
  }));
}
