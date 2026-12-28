import {
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
  startAuthentication,
  startRegistration,
} from '@simplewebauthn/browser';
import { call, refreshEntrance } from './entrance';

const cancelled = (e: unknown) =>
  (e as Error).name === 'NotAllowedError' || (e as Error).name === 'AbortError';
const explain = (e: unknown): never => {
  if (cancelled(e)) throw new Error('Cancelled');
  if ((e as Error).name === 'InvalidStateError') throw new Error('This device already has a passkey');
  throw e;
};

export async function addPasskey(code?: string) {
  const optionsJSON = await call<PublicKeyCredentialCreationOptionsJSON>(
    'POST',
    '/passkey/register-options',
    { code },
  );
  const response = await startRegistration({ optionsJSON }).catch(explain);
  await call('POST', '/passkey/register', { code, response });
  await refreshEntrance();
}

export async function signIn() {
  const optionsJSON = await call<PublicKeyCredentialRequestOptionsJSON>(
    'POST',
    '/passkey/sign-in-options',
    {},
  );
  const response = await startAuthentication({ optionsJSON }).catch(explain);
  await call('POST', '/passkey/sign-in', response);
  await refreshEntrance();
}
