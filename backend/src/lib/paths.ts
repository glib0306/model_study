import fs from 'fs';
import path from 'path';

/** Backend root (the folder with package.json), from either src/ under ts-jest or dist/src/ when compiled. */
export function backendRoot(): string {
  let dir = __dirname;
  for (;;) {
    const pkg = path.join(dir, 'package.json');
    if (fs.existsSync(pkg) && JSON.parse(fs.readFileSync(pkg, 'utf8')).name === 'mars-backend') return dir;
    const parent = path.dirname(dir);
    if (parent === dir) throw new Error('Cannot locate the mars-backend folder');
    dir = parent;
  }
}

/** Repository root: the folder holding backend/, frontend/ and ai-engine/. */
export function repoRoot(): string {
  return path.dirname(backendRoot());
}
