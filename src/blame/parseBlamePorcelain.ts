export type LineBlame = {
  commitId: string;
  authorName: string;
  authorTimeUnix: number;
  summary: string;
  /** True for git's zero-SHA "Not Committed Yet" virtual commit. */
  uncommitted: boolean;
  /** True for controller-synthesized not-yet-saved lines (no git record). */
  unsaved: boolean;
};

const ZERO = '0'.repeat(40);

export function parseBlamePorcelain(stdout: string): LineBlame | null {
  const lines = stdout.split('\n');
  if (lines.length === 0 || lines[0].trim() === '') {
    return null;
  }
  const header = lines[0].split(' ');
  const commitId = header[0] ?? '';
  if (commitId.length !== 40) {
    return null;
  }
  // git's all-zero SHA marks the "Not Committed Yet" virtual commit for a
  // line with uncommitted changes. It still carries a real author-time (the
  // moment the line was written), so the annotation can show a live "n
  // seconds ago" like any committed line.
  const uncommitted = commitId === ZERO;
  let authorName = '';
  let authorTimeUnix = NaN;
  let summary = '';
  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.startsWith('\t') || line.startsWith('filename ')) {
      break;
    }
    if (line.startsWith('author ')) {
      authorName = line.slice('author '.length);
    } else if (line.startsWith('author-time ')) {
      authorTimeUnix = Number.parseInt(line.slice('author-time '.length), 10);
    } else if (line.startsWith('summary ')) {
      summary = line.slice('summary '.length);
    }
  }
  if (authorName === '' || !Number.isFinite(authorTimeUnix)) {
    return null;
  }
  if (uncommitted) {
    // git's raw values ("Not Committed Yet", "Version of X from X") are not
    // user-presentable; normalize them the way mainstream blame tooling does.
    return {
      commitId: ZERO,
      authorName: 'You',
      authorTimeUnix,
      summary: 'Uncommitted changes',
      uncommitted: true,
      unsaved: false,
    };
  }
  return {
    commitId,
    authorName,
    authorTimeUnix,
    summary,
    uncommitted: false,
    unsaved: false,
  };
}
