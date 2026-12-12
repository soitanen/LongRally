import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const tracksDir = path.join(root, 'tracks');

try {
  if (!fs.existsSync(tracksDir)) process.exit(0);
  const files = fs.readdirSync(tracksDir, { withFileTypes: true })
    .filter((f) => f.isFile() && f.name.toLowerCase().endsWith('.longrally-track.json'))
    .map((f) => f.name)
    .sort((a, b) => a.localeCompare(b));

  fs.writeFileSync(path.join(tracksDir, 'manifest.json'), JSON.stringify(files, null, 2) + '\n', 'utf8');
  console.log(`[LongRally] tracks manifest: ${files.length} track(s)`);
} catch (err) {
  console.error('[LongRally] failed to update tracks manifest', err);
  process.exit(0);
}
