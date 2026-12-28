import { QueryClient, useQuery } from '@tanstack/react-query';
import type { Entrance } from '../../shared/types';
import { ApiError, createCall } from './request';

const KEY = 'entrance';

export const newQueryClient = () =>
  new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 15_000,
        gcTime: 7 * 24 * 3600_000,
        retry: (count, e) => count < 2 && !(e instanceof ApiError && e.status >= 400 && e.status < 500),
      },
    },
  });

/** What belongs to no space: who is signed in, which spaces there are, and the notifications. */
export const entranceClient = newQueryClient();
export const refreshEntrance = () => entranceClient.invalidateQueries({ queryKey: [KEY] });
export const call = createCall('/api', refreshEntrance);

function remembered(): Entrance | undefined {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? 'null') ?? undefined;
  } catch {
    return undefined;
  }
}

export const useEntrance = () =>
  useQuery(
    {
      queryKey: [KEY],
      queryFn: async () => {
        const entrance = await call<Entrance>('GET', '/entrance');
        if (entrance.signedIn) localStorage.setItem(KEY, JSON.stringify(entrance));
        else localStorage.removeItem(KEY);
        return entrance;
      },
      staleTime: 60_000,
      initialData: remembered,
      initialDataUpdatedAt: 0,
    },
    entranceClient,
  );
