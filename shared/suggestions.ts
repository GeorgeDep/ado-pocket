type Block = { line: number; end: number; lines: string[] };

const FENCE = /^( {0,3})(`{3,}|~{3,})(.*)$/;

/** The closed `suggestion` blocks of a comment, each with the numbers of the lines that open and close it. */
export function suggestionsIn(content: string): Block[] {
  const found: Block[] = [];
  let open: { marks: string; block: Block | null } | null = null;
  for (const [i, text] of content.split(/\r?\n/).entries()) {
    const [, indent = '', marks = '', info = ''] = FENCE.exec(text) ?? [];
    if (open) {
      if (marks.startsWith(open.marks) && !info.trim()) {
        if (open.block) found.push({ ...open.block, end: i + 1 });
        open = null;
      } else open.block?.lines.push(text);
    } else if (marks && !(marks.startsWith('`') && info.includes('`'))) {
      const suggests = !indent && info.trim().split(/\s/)[0] === 'suggestion';
      open = { marks, block: suggests ? { line: i + 1, end: 0, lines: [] } : null };
    }
  }
  return found;
}

export function suggestionBlock(code: string): string {
  const longest = Math.max(2, ...[...code.matchAll(/`+/g)].map((m) => m[0].length));
  const fence = '`'.repeat(longest + 1);
  return `${fence}suggestion\n${code}\n${fence}`;
}
