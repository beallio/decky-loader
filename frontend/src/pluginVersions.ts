import { compareVersions, validate } from 'compare-versions';

const CORE_VERSION = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:\.(\d+))?/;
// Fork releases append -rust.N to the upstream version; -rc.N is a preview of that fork release.
const FORK_VERSION = /^v?(\d+)\.(\d+)\.(\d+)-rust\.(\d+)(?:-rc\.(\d+))?(?:\+[0-9A-Za-z.-]+)?$/;

interface ForkVersion {
  core: number[];
  rust: number;
  rc: number | null;
}

function compareNumbers(left: number, right: number): number {
  return left === right ? 0 : left > right ? 1 : -1;
}

function compareCores(left: number[], right: number[]): number {
  for (let index = 0; index < Math.max(left.length, right.length); index++) {
    const order = compareNumbers(left[index] ?? 0, right[index] ?? 0);
    if (order !== 0) return order;
  }
  return 0;
}

function coreVersion(version: string): number[] | null {
  const match = CORE_VERSION.exec(version);
  if (!match) return null;
  return [match[1], match[2], match[3], match[4]].map((part) => Number(part ?? 0));
}

function forkVersion(version: string): ForkVersion | null {
  const match = FORK_VERSION.exec(version);
  if (!match) return null;
  const [, major, minor, patch, rust, rc] = match;
  return {
    core: [Number(major), Number(minor), Number(patch), 0],
    rust: Number(rust),
    rc: rc === undefined ? null : Number(rc),
  };
}

/**
 * Compare plugin versions, ranking upstream X.Y.Z below X.Y.Z-rust.N-rc.M below X.Y.Z-rust.N.
 * Returns null when either side is not a valid version.
 */
export function comparePluginVersions(left: string, right: string): number | null {
  if (!validate(left) || !validate(right)) return null;
  const leftFork = forkVersion(left);
  const rightFork = forkVersion(right);
  if (!leftFork && !rightFork) return compareVersions(left, right);

  const leftCore = leftFork?.core ?? coreVersion(left);
  const rightCore = rightFork?.core ?? coreVersion(right);
  if (!leftCore || !rightCore) return compareVersions(left, right);
  const coreOrder = compareCores(leftCore, rightCore);
  if (coreOrder !== 0) return coreOrder;

  if (!leftFork || !rightFork) return leftFork ? 1 : -1;
  const rustOrder = compareNumbers(leftFork.rust, rightFork.rust);
  if (rustOrder !== 0) return rustOrder;
  if (leftFork.rc === null || rightFork.rc === null) {
    return leftFork.rc === rightFork.rc ? 0 : leftFork.rc === null ? 1 : -1;
  }
  return compareNumbers(leftFork.rc, rightFork.rc);
}
