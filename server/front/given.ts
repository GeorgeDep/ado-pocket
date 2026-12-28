import { OWN_SETTINGS } from './launch';
import { organizationName } from './organizations';
import type { Given } from './spaces';

/** The space that the settings of a server name. */
export function givenSpace(env: NodeJS.ProcessEnv): Given {
  for (const name of ['ADO_ORG_URL', 'ADO_PROJECT']) if (!env[name]) throw new Error(`Set ${name} in .env`);
  const url = (env.ADO_ORG_URL as string).replace(/\/+$/, '');
  const mine = OWN_SETTINGS.filter((name) => !['DATA_DIR', 'PORT', 'ORIGIN'].includes(name));
  return {
    env: Object.fromEntries(mine.flatMap((name) => (env[name] ? [[name, env[name] as string]] : []))),
    organization: organizationName(url) ?? (url.split('/').at(-1) as string),
    url,
    project: env.ADO_PROJECT as string,
  };
}
