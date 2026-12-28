import { settings } from './settings';

const env = process.env;

function required(name: string): string {
  const value = env[name];
  if (!value) throw new Error(`Set ${name} in .env`);
  return value;
}

/** The one project that this process is for. */
export const config = {
  dataDir: settings.dataDir,
  adoBase: required('ADO_ORG_URL').replace(/\/+$/, ''),
  adoProject: encodeURIComponent(required('ADO_PROJECT')),
  trimNames: (env.TRIM_NAMES ?? '').split(',').filter(Boolean),
  adoToken: env.ADO_TOKEN || null,
  adoPat: env.ADO_PAT || null,
  tenant: env.AZURE_TENANT || null,
  gitBase: env.GIT_BASE || null,
  watch: env.WATCH !== 'off',
};
