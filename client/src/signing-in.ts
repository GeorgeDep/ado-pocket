import { useRef, useState } from 'react';
import type { SignInAnswer, SignInPrompt } from '../../shared/types';
import { copyText } from './plain';
import type { Call } from './request';

const AGAIN_MS = 1500;

export const NOT_SIGNED_IN = 'The sign-in did not go through';

type Way = {
  call: Call;
  /** Where a sign-in is started; what it came to is one level below. */
  path: string;
  onDone: (account: string) => void;
};
type State = { prompt: SignInPrompt | null; busy: boolean; error: string };

const idle: State = { prompt: null, busy: false, error: '' };

/** A sign-in with Microsoft that goes on in another window, maybe on another device, with a code from here. */
export function useMicrosoft({ call, path, onDone }: Way) {
  const [state, setState] = useState(idle);
  const current = useRef('');

  async function answerTo(id: string): Promise<SignInAnswer | null> {
    while (current.current === id) {
      try {
        const answer = await call<SignInAnswer>('GET', `${path}/${id}`);
        if (answer.state !== 'waiting') return current.current === id ? answer : null;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, AGAIN_MS));
      }
    }
    return null;
  }

  async function start(who: { account?: string; tenant?: string | null } = {}) {
    setState({ ...idle, busy: true });
    try {
      const prompt = await call<SignInPrompt>('POST', path, who);
      current.current = prompt.id;
      setState({ ...idle, prompt });
      const answer = await answerTo(prompt.id);
      if (!answer) return;
      setState(answer.state === 'failed' ? { ...idle, error: NOT_SIGNED_IN } : idle);
      if (answer.state === 'done') onDone(answer.account);
    } catch (e) {
      setState({ ...idle, error: (e as Error).message });
    }
  }

  function giveUp() {
    const id = current.current;
    current.current = '';
    setState(idle);
    if (id) call('DELETE', `${path}/${id}`).catch(() => {});
  }

  function open() {
    if (!state.prompt) return;
    copyText(state.prompt.code).catch(() => {});
    window.open(state.prompt.url, '_blank', 'noreferrer');
  }

  return { ...state, start, giveUp, open };
}
