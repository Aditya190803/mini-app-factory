/**
 * A line diff for the version history view.
 *
 * Common prefix and suffix lines are copied straight through. The middle is a Myers shortest
 * edit script, O((N+M)D), so a small change in a large file does not allocate an N×M matrix.
 * Past the cell cap it still reports the file as changed without line detail.
 */

export type DiffLine = { kind: 'same' | 'added' | 'removed'; text: string };

const MAX_CELLS = 4_000_000;
/** Unbalanced pairs under the cell cap can still make the worst-case D enormous. */
const MAX_SPAN = 8_000;

export function diffLines(before: string, after: string): DiffLine[] | null {
  const a = before.split('\n');
  const b = after.split('\n');
  if (a.length * b.length > MAX_CELLS) return null;

  let start = 0;
  const prefix: DiffLine[] = [];
  while (start < a.length && start < b.length && a[start] === b[start]) {
    prefix.push({ kind: 'same', text: a[start]! });
    start++;
  }

  let aEnd = a.length;
  let bEnd = b.length;
  const suffix: DiffLine[] = [];
  while (aEnd > start && bEnd > start && a[aEnd - 1] === b[bEnd - 1]) {
    suffix.push({ kind: 'same', text: a[aEnd - 1]! });
    aEnd--;
    bEnd--;
  }
  suffix.reverse();

  const middle = myersDiff(a.slice(start, aEnd), b.slice(start, bEnd));
  if (!middle) return null;
  return [...prefix, ...middle, ...suffix];
}

function less(left: number | undefined, right: number | undefined): boolean {
  return left !== undefined && right !== undefined && left < right;
}

function myersDiff(a: string[], b: string[]): DiffLine[] | null {
  if (a.length === 0 && b.length === 0) return [];
  if (a.length === 0) return b.map((text) => ({ kind: 'added', text }));
  if (b.length === 0) return a.map((text) => ({ kind: 'removed', text }));
  if (a.length + b.length > MAX_SPAN) return null;

  const n = a.length;
  const m = b.length;
  const max = n + m;
  const frontier: Record<number, number> = { 1: 0 };
  const trace: Array<Record<number, number>> = [];

  for (let d = 0; d <= max; d++) {
    trace.push({ ...frontier });
    for (let k = -d; k <= d; k += 2) {
      const down = k === -d || (k !== d && less(frontier[k - 1], frontier[k + 1]));
      let x = down ? frontier[k + 1]! : frontier[k - 1]! + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      frontier[k] = x;
      if (x >= n && y >= m) return backtrack(trace, a, b, d);
    }
  }
  return null;
}

function backtrack(trace: Array<Record<number, number>>, a: string[], b: string[], dEnd: number): DiffLine[] {
  let x = a.length;
  let y = b.length;
  const reversed: DiffLine[] = [];
  for (let d = dEnd; d > 0; d--) {
    const frontier = trace[d]!;
    const k = x - y;
    const down = k === -d || (k !== d && less(frontier[k - 1], frontier[k + 1]));
    const prevK = down ? k + 1 : k - 1;
    const prevX = frontier[prevK] ?? 0;
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) {
      reversed.push({ kind: 'same', text: a[x - 1]! });
      x--;
      y--;
    }
    if (x === prevX) {
      reversed.push({ kind: 'added', text: b[y - 1]! });
      y--;
    } else {
      reversed.push({ kind: 'removed', text: a[x - 1]! });
      x--;
    }
  }
  while (x > 0 && y > 0) {
    reversed.push({ kind: 'same', text: a[x - 1]! });
    x--;
    y--;
  }
  while (x > 0) {
    x--;
    reversed.push({ kind: 'removed', text: a[x]! });
  }
  while (y > 0) {
    y--;
    reversed.push({ kind: 'added', text: b[y]! });
  }
  return reversed.reverse();
}

export type FileChange = { path: string; status: 'added' | 'removed' | 'changed' };

/** Which files differ between two snapshots, from the point of view of `from` → `to`. */
export function changedFiles(from: Array<{ path: string; content: string }>, to: Array<{ path: string; content: string }>): FileChange[] {
  const before = new Map(from.map((file) => [file.path, file.content]));
  const after = new Map(to.map((file) => [file.path, file.content]));
  const changes: FileChange[] = [];
  for (const [path, content] of after) {
    if (!before.has(path)) changes.push({ path, status: 'added' });
    else if (before.get(path) !== content) changes.push({ path, status: 'changed' });
  }
  for (const path of before.keys()) if (!after.has(path)) changes.push({ path, status: 'removed' });
  return changes.sort((x, y) => x.path.localeCompare(y.path));
}
