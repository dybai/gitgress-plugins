import { describe, expect, it, vi } from 'vitest';

vi.mock('vscode', () => {
  class MarkdownString {
    isTrusted: boolean | undefined;
    constructor(
      public value: string,
      public supportThemeIcons?: boolean,
    ) {}
  }
  class Hover {
    constructor(public contents: unknown) {}
  }
  return { MarkdownString, Hover };
});

import { BlameHoverProvider, type BlameHoverProviderDeps } from '../../src/blame/BlameHoverProvider';
import type { LineBlame } from '../../src/blame/parseBlamePorcelain';

const ZERO = '0'.repeat(40);
const FS_PATH = 'D:/repo/src/file.ts';

function makeDeps(blame: LineBlame | undefined) {
  return {
    resolveRepo: vi.fn(async () => 'D:/repo'),
    getCachedBlame: vi.fn(() => blame),
    commitDetails: vi.fn(async () => null),
    getLocale: () => 'en',
    nowMs: () => 6000,
  } satisfies BlameHoverProviderDeps & Record<string, unknown> as BlameHoverProviderDeps;
}

function makeBlame(overrides: Partial<LineBlame> = {}): LineBlame {
  return {
    commitId: 'a'.repeat(40),
    authorName: 'dybai',
    authorTimeUnix: 1000,
    summary: 'feat: thing',
    uncommitted: false,
    unsaved: false,
    ...overrides,
  };
}

describe('BlameHoverProvider', () => {
  it('shows the uncommitted note and never calls commitDetails', async () => {
    const deps = makeDeps(
      makeBlame({
        commitId: ZERO,
        authorName: 'You',
        summary: 'Uncommitted changes',
        uncommitted: true,
      }),
    );
    const provider = new BlameHoverProvider(deps);
    const hover = await provider.provideHover(
      { uri: { fsPath: FS_PATH } } as never,
      { line: 2 } as never,
    );
    expect(hover).not.toBeNull();
    expect(deps.commitDetails).not.toHaveBeenCalled();
    const markdown = (hover!.contents as { value: string }).value;
    expect(markdown).toContain('This change has not been committed yet.');
    expect(markdown).not.toContain('command:');
  });

  it('queries commit details for committed lines', async () => {
    const deps = makeDeps(makeBlame());
    const provider = new BlameHoverProvider(deps);
    const hover = await provider.provideHover(
      { uri: { fsPath: FS_PATH } } as never,
      { line: 2 } as never,
    );
    expect(hover).not.toBeNull();
    expect(deps.commitDetails).toHaveBeenCalledTimes(1);
    expect(deps.commitDetails).toHaveBeenCalledWith('D:/repo', 'a'.repeat(40));
    const markdown = (hover!.contents as { value: string }).value;
    expect(markdown).toContain('command:gitgress.revealFromBlame');
  });

  it('returns null when nothing is cached for the line', async () => {
    const deps = makeDeps(undefined);
    const provider = new BlameHoverProvider(deps);
    const hover = await provider.provideHover(
      { uri: { fsPath: FS_PATH } } as never,
      { line: 2 } as never,
    );
    expect(hover).toBeNull();
    expect(deps.commitDetails).not.toHaveBeenCalled();
  });
});
