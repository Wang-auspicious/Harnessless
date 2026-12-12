import assert from 'node:assert/strict';
import test from 'node:test';
import {turnCommunicationContract} from '../../src/shared/turn-communication-contract.ts';

test('turn communication contract is deterministic and bilingual', () => {
  const en = turnCommunicationContract(true);
  const zh = turnCommunicationContract(false);
  assert.match(en, /Before the first tool call of a multi-step task/);
  assert.match(en, /brief one-sentence update/);
  assert.match(en, /outcome/);
  assert.match(zh, /第一次工具调用前/);
  assert.match(zh, /简短进展/);
  assert.match(zh, /结论/);
  assert.notEqual(en, zh);
});

test('contract text is stable across repeated calls', () => {
  assert.equal(
    turnCommunicationContract(true),
    turnCommunicationContract(true),
  );
  assert.equal(
    turnCommunicationContract(false),
    turnCommunicationContract(false),
  );
});
