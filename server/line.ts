import type { ServerEvent } from '../shared/types';
import type { Alert } from './alerts';

/** What a space and the front tell each other, one JSON object a line, over the space's input and output. */
export type Opening = { key: string; env: Record<string, string> };
export type Said =
  | { type: 'ready'; port: number }
  | { type: 'event'; event: ServerEvent }
  | { type: 'alerts'; alerts: Alert[] }
  | { type: 'waiting'; count: number }
  | { type: 'azure'; state: 'ok' | 'expired' };
export type Told = { type: 'attend'; watching: boolean };

export const SPACE_KEY = 'x-space-key';

export async function* lines<T>(stream: ReadableStream<Uint8Array>): AsyncGenerator<T> {
  let text = '';
  const decoder = new TextDecoder();
  for await (const part of stream) {
    text += decoder.decode(part, { stream: true });
    for (let end = text.indexOf('\n'); end >= 0; end = text.indexOf('\n')) {
      yield JSON.parse(text.slice(0, end)) as T;
      text = text.slice(end + 1);
    }
  }
}
