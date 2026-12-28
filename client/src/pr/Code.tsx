import { ChevronLeftIcon, FileIcon, SearchIcon, XIcon } from '@primer/octicons-react';
import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { CodeFile, PrDetail, Token } from '../../../shared/types';
import { SHORTEST_SEARCH, useCodeFile, useFoundCode, useFoundFiles, useLines } from '../api';
import { splitPath } from '../format';
import { openPictures } from '../images';
import { usePrefs } from '../prefs';
import { paths, type Reading } from '../router';
import { rem, scaled } from '../size';
import { useSpace } from '../space';
import { useKept, useKeptPlace, useKeptRef } from '../turning';
import { Bones, Failure } from '../ui/bits';
import { usePhone, useSettled } from '../ui/hooks';
import { NavBar } from '../ui/NavBar';
import { FilePath } from './Changes';
import { Lazy, LINE_HEIGHT } from './DiffView';
import { SelectedText } from './SelectedText';
import { Tokens } from './Tokens';

const SETTLED_MS = 200;
const PAGE = 200;

type Search = (text: string) => void;
type FileProps = { pr: PrDetail; path: string; reading: Reading; onSearch: Search };

export function CodePane({ pr, path, reading, onSearch }: FileProps) {
  const { goUp } = useSpace().navigation;
  const [dir, name] = splitPath(path);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (!document.querySelector('dialog[open], .pswp')) goUp();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  return (
    <section className="diff-pane code-pane" aria-label={path}>
      <header className="diff-head">
        <button type="button" className="icon-button" aria-label="Back" onClick={goUp}>
          <ChevronLeftIcon />
        </button>
        <span className="diff-title" title={path}>
          <span className="file-dir">{dir}</span>
          <strong>{name}</strong>
        </span>
      </header>
      <FileBody pr={pr} path={path} reading={reading} onSearch={onSearch} />
    </section>
  );
}

export function CodeScreen({ pr, path, reading, onSearch }: FileProps) {
  const [dir, name] = splitPath(path);
  return (
    <>
      <NavBar title={name} detail={dir.slice(0, -1)}>
        <button type="button" className="icon-button" aria-label="Search code" onClick={() => onSearch('')}>
          <SearchIcon size={20} />
        </button>
      </NavBar>
      <div className="page">
        <FileBody pr={pr} path={path} reading={reading} onSearch={onSearch} />
      </div>
    </>
  );
}

function FileBody({ pr, path, reading, onSearch }: FileProps) {
  const commit = reading.at ?? pr.headSha;
  const query = useCodeFile(pr.repo.id, commit, path);
  if (query.isError) return <Failure error={query.error} onRetry={query.refetch} />;
  if (!query.data) return <Bones rows={16} />;
  const file = query.data;
  if (file.kind === 'submodule') return <p className="empty">Submodule at {file.sha.slice(0, 7)}</p>;
  if (file.kind === 'binary') return <p className="empty">Binary file</p>;
  if (file.kind === 'image') return <Image repoId={pr.repo.id} path={path} sha={file.sha} />;
  if (file.kind !== 'text') return <p className="empty">This file is too large to show</p>;
  if (file.total === 0) return <p className="empty">Empty file</p>;
  return (
    <CodeLines
      key={`${commit}${path}`}
      repoId={pr.repo.id}
      path={path}
      file={file}
      line={reading.line}
      top={reading.top}
      onSearch={onSearch}
    />
  );
}

function Image({ repoId, path, sha }: { repoId: string; path: string; sha: string }) {
  const { url } = useSpace();
  const image = useRef<HTMLImageElement>(null);
  const src = url(`/repos/${repoId}/blob/${sha}?name=${encodeURIComponent(path)}`);
  const [, name] = splitPath(path);
  return (
    <div className="diff-scroll image-diff">
      <div className="image-pair">
        <button
          type="button"
          className="picture"
          aria-label={`Open image: ${name}`}
          onClick={() => openPictures([{ src, alt: name, element: image.current }], 0)}
        >
          <img src={src} alt={name} ref={image} />
        </button>
      </div>
    </div>
  );
}

type LinesProps = {
  repoId: string;
  path: string;
  file: Extract<CodeFile, { kind: 'text' }>;
  line: number | null;
  top: number | null;
  onSearch: Search;
};

function CodeLines({ repoId, path, file, line, top, onSearch }: LinesProps) {
  const { wrap } = usePrefs();
  const scroller = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const held = useKeptRef<Held | null>(`code/${repoId}/${path}/${file.sha}`, null);
  const [turned] = useState({ line, place: held.current });
  const start = turned.line === line ? turned.place : null;
  const first = Math.min(start?.line ?? line ?? top ?? 1, file.total);
  usePlace(scroller, body, first, line !== null, start, held);
  const digits = `${file.total}`.length;
  return (
    <>
      <div className="diff-scroll code" ref={scroller}>
        <div
          className="diff"
          ref={body}
          data-wrap={wrap || undefined}
          style={
            {
              '--gutter': `max(${rem(38)}, calc(${digits}ch + 1rem))`,
              minWidth: wrap ? undefined : `calc(${file.longest + 2}ch + var(--gutters))`,
            } as React.CSSProperties
          }
        >
          {Array.from({ length: Math.ceil(file.total / PAGE) }, (_, i) => {
            const from = i * PAGE + 1;
            const to = Math.min(from + PAGE - 1, file.total);
            return (
              <Lazy key={from} root={scroller} lines={to - from + 1} eager={first >= from && first <= to}>
                <Page
                  repoId={repoId}
                  path={path}
                  sha={file.sha}
                  from={from}
                  to={to}
                  marked={line !== null && line >= from && line <= to ? line : null}
                />
              </Lazy>
            );
          })}
        </div>
      </div>
      <SelectedText scroller={scroller} onSearch={onSearch} />
    </>
  );
}

type Held = { line: number; below: number };

/** Keeps the same line in place while pages around it load and wrap, which Safari does not do by itself. */
function usePlace(
  scroller: React.RefObject<HTMLDivElement | null>,
  body: React.RefObject<HTMLDivElement | null>,
  first: number,
  centred: boolean,
  start: Held | null,
  kept: React.RefObject<Held | null>,
) {
  useLayoutEffect(() => {
    const view = scroller.current;
    const box = body.current;
    if (!view || !box) return;
    const pages = box.children as HTMLCollectionOf<HTMLElement>;
    let held = start ?? { line: first, below: centred ? view.clientHeight / 3 : 0 };
    let width = view.clientWidth;
    const topOf = (line: number) => {
      const page = pages[Math.floor((line - 1) / PAGE)];
      const row = page?.querySelector<HTMLElement>(`[data-at="${line}"]`);
      return row ? row.offsetTop : (page?.offsetTop ?? 0) + ((line - 1) % PAGE) * scaled(LINE_HEIGHT);
    };
    const restore = () => {
      const to = topOf(held.line) - held.below;
      if (Math.abs(view.scrollTop - to) >= 1) view.scrollTop = to;
    };
    const remember = () => {
      if (view.clientWidth !== width) return;
      const y = view.scrollTop;
      let i = pages.length - 1;
      while (i > 0 && (pages[i]?.offsetTop ?? 0) > y) i--;
      const rows = [...(pages[i]?.querySelectorAll<HTMLElement>('.ln') ?? [])];
      const row = rows.findLast((r) => r.offsetTop <= y);
      const guess = Math.floor((y - (pages[i]?.offsetTop ?? 0)) / scaled(LINE_HEIGHT));
      const line = row ? Number(row.dataset.at) : i * PAGE + 1 + Math.min(Math.max(guess, 0), PAGE - 1);
      held = { line, below: topOf(line) - y };
      kept.current = held;
    };
    restore();
    const observer = new ResizeObserver(() => {
      width = view.clientWidth;
      restore();
    });
    observer.observe(box);
    observer.observe(view);
    view.addEventListener('scroll', remember, { passive: true });
    return () => {
      observer.disconnect();
      view.removeEventListener('scroll', remember);
    };
  }, [scroller, body, first, centred, start, kept]);
}

type PageProps = {
  repoId: string;
  path: string;
  sha: string;
  from: number;
  to: number;
  marked: number | null;
};

const Page = memo(function Page({ repoId, path, sha, from, to, marked }: PageProps) {
  const query = useLines(repoId, path, sha, from, to);
  if (query.isError) return <Failure error={query.error} onRetry={query.refetch} />;
  if (!query.data) return <div style={{ height: rem((to - from + 1) * LINE_HEIGHT) }} />;
  return query.data.map((tokens, i) => (
    <Row key={from + i} n={from + i} tokens={tokens} marked={from + i === marked} />
  ));
});

const Row = memo(function Row({ n, tokens, marked }: { n: number; tokens: Token[]; marked: boolean }) {
  return (
    <div className="ln" data-at={n} data-selected={marked || undefined}>
      <span className="g new">{n}</span>
      <code className="c">
        <Tokens tokens={tokens} />
      </code>
    </div>
  );
});

const FILES_FIRST = 5;
const LONGEST_SEARCH = 400;

type FieldProps = {
  text: string;
  onText: (text: string) => void;
  autoFocus: boolean;
  results: React.RefObject<HTMLDivElement | null>;
};

function SearchField({ text, onText, autoFocus, results }: FieldProps) {
  return (
    <label className="search">
      <SearchIcon />
      <input
        type="search"
        placeholder="Files and code"
        aria-label="Search files and code"
        autoCapitalize="off"
        autoComplete="off"
        autoCorrect="off"
        spellCheck={false}
        maxLength={LONGEST_SEARCH}
        autoFocus={autoFocus}
        value={text}
        onChange={(e) => onText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
          results.current?.querySelector<HTMLElement>('[data-settled] a')?.click();
        }}
      />
    </label>
  );
}

type PanelProps = {
  pr: PrDetail;
  text: string;
  onText: (text: string) => void;
  onClose: () => void;
  reading: Reading | null;
};

export function SearchPanel({ pr, text, onText, onClose, reading }: PanelProps) {
  const results = useRef<HTMLDivElement>(null);
  return (
    <section
      className="search-panel"
      aria-label="Search"
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return;
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }}
    >
      <div className="search-head">
        <SearchField text={text} onText={onText} autoFocus results={results} />
        <button type="button" className="icon-button" aria-label="Close search" onClick={onClose}>
          <XIcon />
        </button>
      </div>
      <div className="scroll" ref={results}>
        <Results pr={pr} text={text} reading={reading} />
      </div>
    </section>
  );
}

export function SearchScreen({ pr, text: given, here }: { pr: PrDetail; text: string; here: boolean }) {
  const { goUp, navigate } = useSpace().navigation;
  const results = useRef<HTMLDivElement>(null);
  const [text, setText] = useState(given);
  const settled = useSettled(text, SETTLED_MS);
  useEffect(() => {
    if (here) navigate(paths.search(pr.id, settled), { replace: true, animate: false });
  }, [here, pr.id, settled]);
  return (
    <>
      <header className="nav-bar">
        <button type="button" className="icon-button" aria-label="Back" onClick={goUp}>
          <ChevronLeftIcon size={24} />
        </button>
        <SearchField text={text} onText={setText} autoFocus={given === ''} results={results} />
      </header>
      <div className="scroll" ref={results}>
        <Results pr={pr} text={text} reading={null} />
      </div>
    </>
  );
}

function Results({ pr, text, reading }: { pr: PrDetail; text: string; reading: Reading | null }) {
  const space = useSpace();
  const { navigate } = space.navigation;
  const phone = usePhone();
  const wanted = useSettled(text, SETTLED_MS);
  const files = useFoundFiles(pr.repo.id, pr.headSha, wanted);
  const code = useFoundCode(pr.repo.id, pr.headSha, wanted);
  const [unfolded, setUnfolded] = useKept(`found/${pr.id}/all`, '');
  const root = useRef<HTMLDivElement>(null);
  const searched = wanted.trim().length >= SHORTEST_SEARCH;
  const waiting = !files.data || (searched && !code.data);
  useKeptPlace(`found/${pr.id}/${wanted}`, root, !waiting);
  if (!text.trim() || !wanted.trim()) return null;
  const error = files.error ?? code.error;
  if (error) {
    const retry = () => {
      files.refetch();
      code.refetch();
    };
    return <Failure error={error} onRetry={retry} />;
  }
  if (!files.data || waiting) return <Bones rows={10} />;
  const found = files.data.paths;
  const groups = (searched && code.data?.files) || [];
  if (found.length === 0 && groups.length === 0) return <p className="empty">Nothing found</p>;
  const settled = wanted === text && !files.isPlaceholderData && !(searched && code.isPlaceholderData);
  const all = unfolded === wanted || groups.length === 0;
  const link = (path: string, line: number | null) => {
    const to = paths.code(pr.id, path, { at: null, line });
    const current = reading !== null && reading.at === null && reading.path === path && reading.line === line;
    return {
      href: space.href(to),
      'aria-current': current || undefined,
      onClick: (e: React.MouseEvent) => {
        if (e.metaKey || e.ctrlKey) return;
        e.preventDefault();
        navigate(to, reading ? { replace: true, animate: false } : { over: true });
      },
    };
  };
  return (
    <div className="found" ref={root} data-settled={settled || undefined}>
      {found.length > 0 && (
        <ul>
          {(all ? found : found.slice(0, FILES_FIRST)).map((path) => (
            <li key={path}>
              <a {...link(path, null)} className="found-file" title={path}>
                <FileIcon />
                <FilePath path={path} stacked={phone} />
              </a>
            </li>
          ))}
          {!all && found.length > FILES_FIRST && (
            <li>
              <button type="button" className="text-button found-more" onClick={() => setUnfolded(wanted)}>
                All {found.length}
                {files.data.more && '+'} files
              </button>
            </li>
          )}
        </ul>
      )}
      {groups.map(({ path, lines, more }) => (
        <section key={path} aria-label={path}>
          <h3 title={path}>
            <FilePath path={path} stacked={false} />
            <span className="count">
              {lines.length}
              {more && '+'}
            </span>
          </h3>
          {lines.map(({ n, s }) => (
            <a key={n} {...link(path, n)} className="found-line">
              <span>{n}</span>
              <code>
                <Tokens tokens={s} />
              </code>
            </a>
          ))}
        </section>
      ))}
      {searched && code.data?.more && <p className="found-end">There are more matches</p>}
    </div>
  );
}
