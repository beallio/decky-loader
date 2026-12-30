// Run with: node --test 'tests/frontend/*.test.mts'
import assert from 'node:assert/strict';
import test from 'node:test';

import { PASSWORD_RETRY_SECONDS, rootApprovalErrorKind } from '../../frontend/src/rootApproval.ts';

function pythonError(name: string, message: string): Error {
  const error = new Error(message);
  error.name = `Python ${name}`;
  return error;
}

test('root approval errors keep wrong passwords, host delays and other host failures apart', () => {
  assert.equal(PASSWORD_RETRY_SECONDS, 5);
  assert.equal(rootApprovalErrorKind(pythonError('WrongPassword', 'wrong sudo password')), 'wrong-password');
  assert.equal(
    rootApprovalErrorKind(pythonError('PasswordWait', 'wait 3 seconds after a wrong sudo password')),
    'retry-wait',
  );
  assert.equal(rootApprovalErrorKind(pythonError('Cancelled', 'The root plugin prompt has ended')), 'cancelled');
  assert.equal(rootApprovalErrorKind(pythonError('Exception', 'wrong sudo password')), 'other');
  assert.equal(rootApprovalErrorKind(pythonError('Exception', 'sudo did not answer the password check')), 'other');
  assert.equal(rootApprovalErrorKind('wrong sudo password'), 'other');
});
