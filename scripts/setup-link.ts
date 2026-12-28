import { openAccess } from '../server/front/access';
import { setupCode } from '../server/front/auth';
import { settings } from '../server/settings';

const access = openAccess(settings.dataDir);
console.log(`${settings.origin}/setup#${setupCode(access)}`);
access.close();
