import { createContext, type ReactNode, useContext, useState } from 'react';
import type { Suggestion } from '../../shared/types';
import { usePrAction } from './api';
import { Tokens } from './pr/Tokens';
import { useSpace } from './space';

type Suggested = { pr: number; found: Suggestion[]; onApplied: () => void };
export const SuggestedIn = createContext<Suggested | null>(null);

export function CodeBlock({ line, children }: { line: number | undefined; children: ReactNode }) {
  const suggested = useContext(SuggestedIn);
  const suggestion = suggested?.found.find((s) => s.line === line);
  if (!suggested || !suggestion) return <pre>{children}</pre>;
  return <SuggestedChange key={suggestion.id} {...suggested} suggestion={suggestion} />;
}

function SuggestedChange({ pr, suggestion, onApplied }: Suggested & { suggestion: Suggestion }) {
  const { queryClient } = useSpace();
  const act = usePrAction(pr);
  const [busy, setBusy] = useState(false);
  const apply = async () => {
    setBusy(true);
    if (await act('POST', `/suggestions/${suggestion.id}/apply`)) onApplied();
    else await queryClient.invalidateQueries({ queryKey: ['pr', pr] });
    setBusy(false);
  };
  const { before, after, canApply } = suggestion;
  const lines = [
    ...before.map((tokens) => ({ sign: '-', tokens })),
    ...after.map((tokens) => ({ sign: '+', tokens })),
  ];
  return (
    <div className="suggestion">
      {lines.map(({ sign, tokens }, i) => (
        <div key={i} className="ln" data-t={sign}>
          <code className="c">
            <Tokens tokens={tokens} />
          </code>
        </div>
      ))}
      {canApply && (
        <div className="suggestion-foot">
          <button type="button" className="button" disabled={busy} onClick={apply}>
            Apply
          </button>
        </div>
      )}
    </div>
  );
}
