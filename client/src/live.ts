import type { QueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import type { ServerEvent } from '../../shared/types';
import { refreshEntrance } from './entrance';
import { useSpace } from './space';

const RECONNECT_MS = 3000;

function apply(event: ServerEvent, queryClient: QueryClient) {
  if (event.type === 'list') {
    for (const key of ['prs', 'found']) queryClient.invalidateQueries({ queryKey: [key] });
  }
  if (event.type === 'pr') {
    queryClient.invalidateQueries({ queryKey: ['pr', event.id] });
    queryClient.invalidateQueries({ queryKey: ['drafts', event.id] });
  }
  if (event.type === 'runs') {
    for (const key of ['runs', 'environments', 'prRuns']) queryClient.invalidateQueries({ queryKey: [key] });
  }
  if (event.type === 'run') {
    for (const key of ['run', 'tests']) queryClient.invalidateQueries({ queryKey: [key, event.id] });
  }
  if (event.type === 'azure') queryClient.invalidateQueries();
  if (event.type === 'spaces') refreshEntrance();
}

const followed = [
  'session',
  'prs',
  'found',
  'pr',
  'files',
  'drafts',
  'runs',
  'run',
  'tests',
  'prRuns',
  'environments',
  'board',
  'ticket',
];

const catchUp = (queryClient: QueryClient) => {
  for (const key of followed) {
    queryClient.invalidateQueries({ queryKey: [key] });
  }
};

/** Follows the space on screen, and what changes about the others. */
export function useLiveUpdates() {
  const { url, queryClient } = useSpace();
  const opened = useRef(false);
  useEffect(() => {
    let source: EventSource | null = null;
    let retry = 0;

    const connect = () => {
      source?.close();
      source = new EventSource(url('/events'));
      source.onopen = () => {
        if (opened.current) {
          catchUp(queryClient);
          refreshEntrance();
        }
        opened.current = true;
      };
      source.onmessage = (e) => apply(JSON.parse(e.data) as ServerEvent, queryClient);
      source.onerror = () => {
        source?.close();
        window.clearTimeout(retry);
        retry = window.setTimeout(connect, RECONNECT_MS);
      };
    };
    const onVisibility = () => {
      window.clearTimeout(retry);
      if (document.visibilityState === 'visible') connect();
      else source?.close();
    };
    connect();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.clearTimeout(retry);
      source?.close();
    };
  }, [url, queryClient]);
}
