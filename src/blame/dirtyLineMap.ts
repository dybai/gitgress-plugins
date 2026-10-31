export const DIRTY_MAP_CELL_BUDGET = 1_000_000;

function splitLines(text: string): string[] {
  return text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
}

/**
 * Map each buffer line index to its on-disk line index, or null when the
 * buffer line is edited/inserted. Returns null when the remaining diff
 * middle is too large to map cheaply (the caller falls back to whole-file
 * suppression). Inputs are normalized to LF before diffing.
 */
export function mapBufferLinesToDisk(
  diskText: string,
  bufferText: string,
): (number | null)[] | null {
  const disk = splitLines(diskText);
  const buffer = splitLines(bufferText);
  const result: (number | null)[] = new Array(buffer.length);

  let prefix = 0;
  while (
    prefix < disk.length &&
    prefix < buffer.length &&
    disk[prefix] === buffer[prefix]
  ) {
    result[prefix] = prefix;
    prefix += 1;
  }
  let suffix = 0;
  while (
    suffix < disk.length - prefix &&
    suffix < buffer.length - prefix &&
    disk[disk.length - 1 - suffix] === buffer[buffer.length - 1 - suffix]
  ) {
    result[buffer.length - 1 - suffix] = disk.length - 1 - suffix;
    suffix += 1;
  }

  const diskMid = disk.slice(prefix, disk.length - suffix);
  const bufferMid = buffer.slice(prefix, buffer.length - suffix);
  if (bufferMid.length === 0) {
    return result;
  }
  if (diskMid.length * bufferMid.length > DIRTY_MAP_CELL_BUDGET) {
    return null;
  }

  // LCS table over the trimmed middle: rows = disk, cols = buffer.
  const rows = diskMid.length + 1;
  const cols = bufferMid.length + 1;
  const dp: Uint32Array[] = [];
  for (let i = 0; i < rows; i += 1) {
    dp.push(new Uint32Array(cols));
  }
  for (let i = diskMid.length - 1; i >= 0; i -= 1) {
    for (let j = bufferMid.length - 1; j >= 0; j -= 1) {
      dp[i]![j] =
        diskMid[i] === bufferMid[j]
          ? dp[i + 1]![j + 1]! + 1
          : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
    }
  }

  let i = 0;
  let j = 0;
  while (i < diskMid.length && j < bufferMid.length) {
    if (diskMid[i] === bufferMid[j]) {
      result[prefix + j] = prefix + i;
      i += 1;
      j += 1;
    } else if (dp[i]![j + 1]! > dp[i + 1]![j]!) {
      result[prefix + j] = null;
      j += 1;
    } else {
      // Disk line deleted: no buffer line to mark.
      i += 1;
    }
  }
  while (j < bufferMid.length) {
    result[prefix + j] = null;
    j += 1;
  }
  return result;
}
