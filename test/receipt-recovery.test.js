const test = require('node:test');
const assert = require('node:assert/strict');
const { BrokerService } = require('../broker-service');
const { recoverReceipt } = require('../receipt-recovery');
const { receipt, setup } = require('../test-support/printer-port');

function reconnectable(port) {
  port.reconnections = [];
  port.close = callback => { port.reconnections.push('close'); port.isOpen = false; port.emit('close'); callback(); };
  port.open = callback => { port.reconnections.push('open'); port.isOpen = true; callback(); };
  port.flush = callback => { port.reconnections.push('flush'); callback(); };
}
async function lostFooter(t, id = 'pos:paper-recovery') {
  const fixture = setup(t);
  const { port, broker, journal } = fixture;
  reconnectable(port);
  port.disconnectOn = '28;0$z';
  await assert.rejects(broker.printAdvancedReceipt(receipt, { operationId: id }), e => e.operation.state === 'unknown');
  assert.equal(journal.get(id).fiscalCloseAcknowledged.transactionOk, true);
  port.disconnectOn = undefined;
  return { ...fixture, id };
}

test('checking after fiscal close reconnects for reads, persists full proof, unblocks, and never prints twice', async t => {
  const { broker, port, journal, reopen, id } = await lostFooter(t);
  const printCount = port.mutations.length;
  const result = await broker.reconcile(id);
  assert.equal(result.state, 'fiscal_confirmed');
  assert.equal(result.result.receipt.documentNumber, 101);
  assert.equal(result.result.receipt.dailyReceiptNumber, 8);
  assert.equal(result.result.receipt.confirmation, 'thermal_status_and_counters');
  assert.equal(result.after.counter.lastDocumentNumber, 101);
  assert.equal(result.reconciliation.type, 'acknowledged_close_and_fresh_counters');
  assert.match(result.reconciliation.previousError, /zamknięty/);
  assert.deepEqual(journal.blocked(), []);
  assert.deepEqual(port.reconnections, ['open', 'flush']);
  assert.equal(port.mutations.length, printCount);
  const readCount = port.writes.length;
  assert.deepEqual(await broker.reconcile(id), result);
  assert.equal(port.writes.length, readCount);
  journal.close();
  const restarted = new BrokerService({}, reopen());
  assert.deepEqual(await restarted.reconcile(id), result);
});

test('paper delay times out after close; checking reconnects an open port and discards late old data', async t => {
  const { broker, port, journal } = setup(t);
  reconnectable(port);
  port.onMutation = command => { if (command.includes('28;0$z')) port.silent = true; };
  await assert.rejects(broker.printAdvancedReceipt(receipt, { operationId: 'pos:paper-timeout' }), /Timeout/);
  assert.equal(journal.get('pos:paper-timeout').state, 'unknown');
  const printed = port.mutations.length;
  const close = port.close;
  port.close = callback => { port.emit('data', Buffer.from([0x6d])); close(callback); };
  port.silent = false;
  const result = await broker.reconcile('pos:paper-timeout');
  assert.equal(result.state, 'fiscal_confirmed');
  assert.deepEqual(port.reconnections, ['close', 'open', 'flush']);
  assert.equal(port.mutations.length, printed);
});

test('proof requires this operation acknowledgement, both exact counters, hardware, identity and unchanged fiscal state', async t => {
  const { raw, journal, id } = await lostFooter(t);
  const after = await raw.getRecoverySnapshot(), record = journal.get(id);
  assert.equal(recoverReceipt(record, after).confirmed, true);
  const cases = [
    ['missing close acknowledgement', r => { delete r.fiscalCloseAcknowledged; }, 'CLOSE_NOT_ACKNOWLEDGED'],
    ['unacknowledged command', r => { r.fiscalCloseAcknowledged.commandOk = false; }, 'CLOSE_NOT_ACKNOWLEDGED'],
    ['other printer', (_r, a) => { a.identity.uniqueNumber = 'OTHER'; }, 'PRINTER_MISMATCH'],
    ['transaction open', (_r, a) => { a.transaction.transactionOpen = true; }, 'TRANSACTION_NOT_CLOSED'],
    ['second transaction status open', (_r, a) => { a.status.isTransactionOpen = true; }, 'TRANSACTION_NOT_CLOSED'],
    ['failed last transaction', (_r, a) => { a.status.lastTransactionOk = false; }, 'TRANSACTION_NOT_CLOSED'],
    ['paper missing', (_r, a) => { a.hardware.paperOrBatteryError = true; }, 'DEVICE_NOT_READY'],
    ['command error', (_r, a) => { a.status.lastCommandError = 39; }, 'DEVICE_NOT_READY'],
    ['last error', (_r, a) => { a.lastErrorCode = 39; }, 'DEVICE_NOT_READY'],
    ['RAM reset', (_r, a) => { a.status.ramResets++; }, 'DEVICE_STATE_CHANGED'],
    ['VAT changed', (_r, a) => { a.status.vatRates.A = 22; }, 'DEVICE_STATE_CHANGED'],
    ['unchanged document', (_r, a) => { a.counter.lastDocumentNumber--; }, 'COUNTERS_AMBIGUOUS'],
    ['two documents', (_r, a) => { a.counter.lastDocumentNumber++; }, 'COUNTERS_AMBIGUOUS'],
    ['daily counter unchanged', (_r, a) => { a.status.receiptsSinceDailyReport--; }, 'COUNTERS_AMBIGUOUS'],
    ['daily report reset', (_r, a) => { a.status.receiptsSinceDailyReport = 0; }, 'COUNTERS_AMBIGUOUS'],
    ['clock missing', (_r, a) => { delete a.clock; }, 'CLOCK_MISSING'],
  ];
  for (const [label, change, code] of cases) {
    const r = structuredClone(record), a = structuredClone(after);
    change(r, a);
    assert.deepEqual(recoverReceipt(r, a).code, code, label);
    assert.equal(recoverReceipt(r, a).confirmed, false, label);
  }
});

test('unknown without fiscal-close acknowledgement stays fenced even when a current TRF flag looks successful', async t => {
  const { broker, port, journal, id } = await lostFooter(t);
  const record = journal.get(id);
  delete record.fiscalCloseAcknowledged;
  journal.save(record);
  const mutations = port.mutations.length;
  const result = await broker.reconcile(id);
  assert.equal(result.state, 'unknown');
  assert.equal(result.receiptRecovery.code, 'CLOSE_NOT_ACKNOWLEDGED');
  assert.equal(port.mutations.length, mutations);
  await assert.rejects(broker.printDailyReport(), e => e.code === 'REVIEW_REQUIRED');
});

test('additional unresolved operation and ambiguous counters retain the original unknown and never invent a receipt', async t => {
  const { broker, port, journal, id } = await lostFooter(t);
  journal.save({ id: 'pos:other', kind: 'printAdvancedReceipt', state: 'unknown' });
  assert.equal((await broker.reconcile(id)).receiptRecovery.code, 'OTHER_UNRESOLVED_OPERATION');
  journal.save({ ...journal.get('pos:other'), state: 'not_fiscalized' });
  port.document++;
  const checked = await broker.reconcile(id);
  assert.equal(checked.state, 'unknown');
  assert.equal(checked.receiptRecovery.code, 'COUNTERS_AMBIGUOUS');
  assert.equal(checked.result?.receipt, undefined);
});

test('failed connection or durable save cannot clear the broker fence', async t => {
  const f = await lostFooter(t);
  f.port.open = callback => callback(Error('USB unavailable'));
  await assert.rejects(f.broker.reconcile(f.id), /USB unavailable/);
  assert.equal(f.journal.get(f.id).state, 'unknown');
  reconnectable(f.port);
  const original = f.journal.save.bind(f.journal);
  f.journal.save = record => {
    if (record.state === 'fiscal_confirmed') { f.journal.healthy = false; throw Error('disk full'); }
    return original(record);
  };
  await assert.rejects(f.broker.reconcile(f.id), /disk full/);
  assert.equal(f.journal.get(f.id).state, 'unknown');
  assert.deepEqual(f.journal.blocked(), [f.id]);
});

test('parallel checks cannot interleave USB evidence', async t => {
  const { broker, id } = await lostFooter(t);
  const first = broker.reconcile(id);
  await assert.rejects(broker.reconcile(id), e => e.code === 'PRINTER_BUSY');
  assert.equal((await first).state, 'fiscal_confirmed');
});
