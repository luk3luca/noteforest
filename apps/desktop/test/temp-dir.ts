import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * A temp directory whose path is already canonical.
 *
 * macOS reports `os.tmpdir()` under `/var`, a symlink to `/private/var`.
 * Package paths come back from `fs.realpath`, so tests must compare canonical
 * paths or every prefix check fails.
 */
export async function makeTempDir(prefix: string): Promise<string> {
  return fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), prefix)));
}
