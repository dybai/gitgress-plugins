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
    getUnsavedBlame: vi.fn(() => undefined),
    commitDetails: vi.fn(async () => null),
    getLocale: () => 'en',
    shouldShow: vi.fn(() => true),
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
    expect(deps.resolveRepo).not.toHaveBeenCalled();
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
    expect(deps.resolveRepo).toHaveBeenCalledTimes(1);
    expect(deps.resolveRepo).toHaveBeenCalledWith([FS_PATH]);
    expect(deps.commitDetails).toHaveBeenCalledTimes(1);
    expect(deps.commitDetails).toHaveBeenCalledWith('D:/repo', 'a'.repeat(40));
    expect(deps.getUnsavedBlame).not.toHaveBeenCalled();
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

  it('falls back to the live unsaved record when nothing is cached', async () => {
    const deps = makeDeps(undefined);
    (deps.getUnsavedBlame as ReturnType<typeof vi.fn>).mockReturnValue(
      makeBlame({
        commitId: '',
        authorName: 'You',
        summary: 'Unsaved changes',
        unsaved: true,
      }),
    );
    const provider = new BlameHoverProvider(deps);
    const hover = await provider.provideHover(
      { uri: { fsPath: FS_PATH } } as never,
      { line: 2 } as never,
    );
    expect(hover).not.toBeNull();
    expect(deps.getUnsavedBlame).toHaveBeenCalledWith(FS_PATH, 2);
    expect(deps.commitDetails).not.toHaveBeenCalled();
    expect(deps.resolveRepo).not.toHaveBeenCalled();
    const markdown = (hover!.contents as { value: string }).value;
    expect(markdown).toContain('This change has not been saved yet.');
    expect(markdown).not.toContain('command:');
  });

  it('returns null when neither the cache nor the unsaved path has a record', async () => {
    const deps = makeDeps(undefined);
    const provider = new BlameHoverProvider(deps);
    const hover = await provider.provideHover(
      { uri: { fsPath: FS_PATH } } as never,
      { line: 2 } as never,
    );
    expect(hover).toBeNull();
    expect(deps.getUnsavedBlame).toHaveBeenCalledTimes(1);
  });

  it('returns null when shouldShow is false without consulting the cache', async () => {
    const deps = makeDeps(makeBlame());
    (deps.shouldShow as ReturnType<typeof vi.fn>).mockReturnValue(false);
    const provider = new BlameHoverProvider(deps);
    const hover = await provider.provideHover(
      { uri: { fsPath: FS_PATH } } as never,
      { line: 2 } as never,
    );
    expect(hover).toBeNull();
    expect(deps.getCachedBlame).not.toHaveBeenCalled();
    expect(deps.getUnsavedBlame).not.toHaveBeenCalled();
    expect(deps.resolveRepo).not.toHaveBeenCalled();
    expect(deps.commitDetails).not.toHaveBeenCalled();
  });
});
