import { inRepos, isAddress, matches, numberIn, prFields } from '../../shared/search';
import type { ListedPr } from '../../shared/types';

type Search = {
  text: string;
  repos: string[];
  loaded: ListedPr[];
  found: ListedPr[];
  /** Whether `found` answers this very text, and not one typed before it. */
  answered: boolean;
};

export function findIn({ text, repos, loaded, found, answered }: Search): ListedPr[] {
  const known = new Map(loaded.map((pr) => [pr.id, pr]));
  const fits = (pr: ListedPr) =>
    !isAddress(text) && inRepos(repos, pr.repo.id) && matches(text, ...prFields(pr));
  const all = new Map([...known].filter(([, pr]) => fits(pr)));
  for (const pr of found) if (answered || fits(pr)) all.set(pr.id, known.get(pr.id) ?? pr);
  const number = numberIn(text);
  return [...all.values()].sort((a, b) => Number(b.id === number) - Number(a.id === number) || b.id - a.id);
}
