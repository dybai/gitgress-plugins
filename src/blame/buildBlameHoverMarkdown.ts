import { formatBlameFullDate, formatBlameRelativeTime } from './relativeTime';

export type BlameHoverMarkdownInput = {
  commitId: string;
  authorName: string;
  authorTimeUnix: number;
  summary: string;
  fullMessage: string;
  additions: number;
  deletions: number;
  nowMs: number;
  locale: string;
  /** True when the line has no real commit yet (zero-SHA virtual commit). */
  uncommitted?: boolean;
  /** True when the line is edited in a dirty buffer (no git record yet). */
  unsaved?: boolean;
};

function commandLink(command: string, commitId: string): string {
  return `command:${command}?${encodeURIComponent(JSON.stringify([commitId]))}`;
}

/**
 * Build the trusted-markdown body for the editor blame hover.
 * Returned as a plain string; `BlameHoverProvider` wraps it in
 * `new vscode.MarkdownString(text, true)`.
 */
export function buildBlameHoverMarkdown(input: BlameHoverMarkdownInput): string {
  const {
    commitId,
    authorName,
    authorTimeUnix,
    summary,
    fullMessage,
    additions,
    deletions,
    nowMs,
    locale,
    uncommitted,
    unsaved,
  } = input;

  if (unsaved === true) {
    const footer = `${authorName}, ${formatBlameRelativeTime(
      authorTimeUnix,
      nowMs,
      locale,
    )} (${formatBlameFullDate(authorTimeUnix, locale)})`;
    const note: string[] = [];
    note.push('**Unsaved changes**');
    note.push('');
    note.push('This change has not been saved yet.');
    note.push('');
    note.push('---');
    note.push('');
    note.push(escapeMarkdownText(footer));
    return note.join('\n');
  }

  if (uncommitted === true) {
    const footer = `${authorName}, ${formatBlameRelativeTime(
      authorTimeUnix,
      nowMs,
      locale,
    )} (${formatBlameFullDate(authorTimeUnix, locale)})`;
    const note: string[] = [];
    note.push('**Uncommitted changes**');
    note.push('');
    note.push('This change has not been committed yet.');
    note.push('');
    note.push('---');
    note.push('');
    note.push(escapeMarkdownText(footer));
    return note.join('\n');
  }

  const body = fullMessage.trim() !== '' ? fullMessage.trim() : summary;
  const bodyLines = body.split('\n');
  const subject = bodyLines[0] !== undefined && bodyLines[0].trim() !== '' ? bodyLines[0].trim() : summary;
  const restLines = bodyLines.slice(1);
  const bodyText = restLines.join('\n').trim();

  const lines: string[] = [];
  lines.push(`**${escapeMarkdownText(subject)}**`);
  if (bodyText !== '') {
    lines.push('');
    lines.push(bodyText);
  }
  lines.push('');
  lines.push('---');
  lines.push('');
  const footer = `${authorName}, ${formatBlameRelativeTime(
    authorTimeUnix,
    nowMs,
    locale,
  )} (${formatBlameFullDate(authorTimeUnix, locale)})`;
  lines.push(`${escapeMarkdownText(footer)} · \u002B${additions} \u2212${deletions}`);
  lines.push('');
  // The action row's spacing uses Unicode space escapes because rendered HTML
  // collapses runs of plain spaces. Tune the widths by swapping these escapes:
  //   \u200A hair space  — narrowest gap
  //   \u2009 thin space  — current: icon ↔ short hash ("a little gap")
  //   \u2002 en space / \u2000 en quad — half an em; current: between buttons
  //   \u2003 em space    — widest option (double the en space)
  lines.push(
    `[$(git-commit)\u2009${commitId.slice(0, 7)}](${commandLink('gitgress.revealFromBlame', commitId)} "Reveal in GitGress")\u2000` +
      `[$(copy)](${commandLink('gitgress.copyBlameHash', commitId)} "Copy Hash")`,
  );
  return lines.join('\n');
}

/**
 * Escape text meant to be shown verbatim outside code spans. Only the
 * characters markdown treats specially outside links are escaped.
 */
function escapeMarkdownText(text: string): string {
  return text.replace(/([\\`*_{}[\]()#+!])/g, '\\$1');
}
