import { homedir } from 'node:os';
import { join } from 'node:path';

const env = process.env;

/** What the front of a server runs with; the settings of a project are in `config.ts`. */
export const settings = {
  port: Number(env.PORT || 8960),
  origin: env.ORIGIN || 'http://localhost:8960',
  dataDir: env.DATA_DIR || join(homedir(), '.local/share/ado-pocket'),
};
