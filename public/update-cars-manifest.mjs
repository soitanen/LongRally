import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const carsDir = path.join(root, 'cars');

try {
  if (!fs.existsSync(carsDir)) process.exit(0);
  const dirs = fs.readdirSync(carsDir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort((a, b) => a.localeCompare(b));

  const cars = [];
  for (const dir of dirs) {
    const carJson = path.join(carsDir, dir, 'car.json');
    if (fs.existsSync(carJson)) cars.push(`${dir}/car.json`);
  }

  const manifest = { cars };
  fs.writeFileSync(path.join(carsDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  console.log(`[LongRally] cars manifest: ${cars.length} car(s)`);
} catch (err) {
  console.error('[LongRally] failed to update cars manifest', err);
  process.exit(0);
}
