import assert from 'node:assert/strict';
import test from 'node:test';
import { wasRecipientAcceptedBySmtp } from '../utils/emailSender.js';

test('SMTP recipient acceptance matches the configured destination case-insensitively', () => {
  assert.equal(wasRecipientAcceptedBySmtp(['<Admin@Example.com>'], 'admin@example.com'), true);
  assert.equal(wasRecipientAcceptedBySmtp(['other@example.com'], 'admin@example.com'), false);
  assert.equal(wasRecipientAcceptedBySmtp([], 'admin@example.com'), false);
  assert.equal(wasRecipientAcceptedBySmtp(undefined, 'admin@example.com'), false);
});
