// Wait after a wrong sudo password, matching the root host's retry delay.
export const PASSWORD_RETRY_SECONDS = 5;

export type RootApprovalErrorKind = 'wrong-password' | 'retry-wait' | 'cancelled' | 'other';

export function rootApprovalErrorKind(error: unknown): RootApprovalErrorKind {
  const name = error instanceof Error ? error.name : '';
  if (name === 'Python WrongPassword') return 'wrong-password';
  if (name === 'Python PasswordWait') return 'retry-wait';
  if (name === 'Python Cancelled') return 'cancelled';
  return 'other';
}
