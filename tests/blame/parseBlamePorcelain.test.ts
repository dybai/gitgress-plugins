import { describe, expect, it } from 'vitest';
import { parseBlamePorcelain } from '../../src/blame/parseBlamePorcelain';

const ZERO = '0'.repeat(40);

const SAMPLE = [
  '6e31b7212310042c0b58c2e3d7cf13d5199d41b9 5 5 1',
  'author dybai',
  'author-mail <bdy1234567@126.com>',
  'author-time 1793245396',
  'author-tz +0800',
  'committer dybai',
  'committer-mail <bdy1234567@126.com>',
  'committer-time 1793245396',
  'committer-tz +0800',
  'summary feat: add copyCommitHash webview message',
  'previous 4efc0458cd88b47f9d0e7d8026e9c1d675ccb04a package.json',
  'filename package.json',
  '\t  "version": "1.0.20",',
  '',
].join('\n');

const UNCOMMITTED = [
  `${ZERO} 1 1 2`,
  'author Not Committed Yet',
  'author-mail <not.committed.yet>',
  'author-time 1793381703',
  'author-tz +0800',
  'committer Not Committed Yet',
  'committer-mail <not.committed.yet>',
  'committer-time 1793381703',
  'committer-tz +0800',
  'summary Version of foo.ts from foo.ts',
  'filename foo.ts',
  '\tconst x = 1;',
  '',
].join('\n');

describe('parseBlamePorcelain', () => {
  it('parses the first commit record', () => {
    expect(parseBlamePorcelain(SAMPLE)).toEqual({
      commitId: '6e31b7212310042c0b58c2e3d7cf13d5199d41b9',
      authorName: 'dybai',
      authorTimeUnix: 1793245396,
      summary: 'feat: add copyCommitHash webview message',
      uncommitted: false,
      unsaved: false,
    });
  });

  it('returns null for empty output', () => {
    expect(parseBlamePorcelain('')).toBeNull();
  });

  it('normalizes the all-zero virtual commit into an uncommitted record', () => {
    expect(parseBlamePorcelain(UNCOMMITTED)).toEqual({
      commitId: ZERO,
      authorName: 'You',
      authorTimeUnix: 1793381703,
      summary: 'Uncommitted changes',
      uncommitted: true,
      unsaved: false,
    });
  });

  it('returns null for a zero-SHA record without an author-time', () => {
    const noTime = UNCOMMITTED
      .split('\n')
      .filter((line) => !line.startsWith('author-time '))
      .join('\n');
    expect(parseBlamePorcelain(noTime)).toBeNull();
  });

  it('marks parsed records as not unsaved', () => {
    expect(parseBlamePorcelain(SAMPLE)).toMatchObject({ unsaved: false });
    const uncommitted = [
      `${'0'.repeat(40)} 1 1 2`,
      'author Not Committed Yet',
      'author-mail <not.committed.yet>',
      'author-time 1793381703',
      'author-tz +0800',
      'committer Not Committed Yet',
      'committer-mail <not.committed.yet>',
      'committer-time 1793381703',
      'committer-tz +0800',
      'summary Version of foo.ts from foo.ts',
      'filename foo.ts',
      '\tconst x = 1;',
      '',
    ].join('\n');
    expect(parseBlamePorcelain(uncommitted)).toMatchObject({ unsaved: false });
  });
});
