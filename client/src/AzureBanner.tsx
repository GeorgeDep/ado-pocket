import { useRenewal } from './dialogs/Accounts';
import { useEntrance } from './entrance';
import { useSpace } from './space';

export function AzureBanner() {
  const { id, call } = useSpace();
  const entrance = useEntrance().data;
  const space = entrance?.spaces.find((s) => s.id === id);
  const account = entrance?.accounts.find((a) => a.id === space?.account);
  const { start, sheet } = useRenewal(call, account);
  const token = account?.kind === 'token';
  return (
    <div className="banner" role="alert">
      <span>{token ? 'Access token expired' : 'Azure sign-in expired'}</span>
      {(token ? entrance?.manages && !account.fixed : true) && (
        <button type="button" className="button" onClick={start}>
          {token ? 'Enter a new one' : 'Sign in again'}
        </button>
      )}
      {sheet}
    </div>
  );
}
