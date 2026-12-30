export type BranchError = 'save' | 'check';

export interface BranchResult<T> {
  value: T;
  saved: T;
  error?: BranchError;
}

export async function applyBranch<T>(
  next: T,
  saved: T,
  save: (value: T) => Promise<void>,
  check: () => Promise<unknown>,
): Promise<BranchResult<T>> {
  try {
    await save(next);
  } catch {
    return { value: saved, saved, error: 'save' };
  }
  try {
    await check();
    return { value: next, saved: next };
  } catch {
    return { value: next, saved: next, error: 'check' };
  }
}
