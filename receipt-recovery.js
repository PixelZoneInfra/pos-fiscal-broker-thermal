// Recover only a missing post-print observation. An acknowledged fiscal close
// belongs to this durable operation; a printer's current TRF flag alone does not.
const { hash } = require('./operation-journal');

const refusal = (code, reason) => ({ confirmed: false, code, reason });
const closed = value => value?.fiscal === true && value.commandOk === true &&
  value.transactionOpen === false && value.transactionOk === true;

function recoverReceipt(record, after) {
  if (record.kind !== 'printAdvancedReceipt' || record.state !== 'unknown') {
    return refusal('NOT_ELIGIBLE', 'Ta operacja nie kwalifikuje się do odzyskania zakończonego wydruku.');
  }
  if (!closed(record.fiscalCloseAcknowledged)) {
    return refusal('CLOSE_NOT_ACKNOWLEDGED', 'Brak zapisanego potwierdzenia zamknięcia tej transakcji fiskalnej. Potrzebna jest weryfikacja dokumentu przez kierownika.');
  }
  const before = record.before;
  if (!before?.identity?.uniqueNumber || after?.identity?.uniqueNumber !== before.identity.uniqueNumber) {
    return refusal('PRINTER_MISMATCH', 'Odczyt dotyczy innej drukarki niż ta użyta przy sprzedaży.');
  }
  if (!closed(after.transaction) || after.status?.isFiscal !== true ||
      after.status.isTransactionOpen !== false || after.status.lastTransactionOk !== true) {
    return refusal('TRANSACTION_NOT_CLOSED', 'Drukarka nie potwierdziła poprawnie zakończonej transakcji. Sprawdź papier i komunikat na urządzeniu, następnie sprawdź stan ponownie.');
  }
  if (after.hardware?.online !== true || after.hardware.paperOrBatteryError !== false ||
      after.hardware.mechanismError !== false || after.lastErrorCode !== 0 || after.status.lastCommandError !== 0) {
    return refusal('DEVICE_NOT_READY', 'Drukarka nadal zgłasza błąd lub nie jest gotowa. Usuń przyczynę na urządzeniu i ponownie sprawdź stan sprzedaży.');
  }
  if (!Number.isSafeInteger(before.status?.ramResets) || before.status.ramResets !== after.status.ramResets ||
      !before.status.vatRates || !after.status.vatRates || hash(before.status.vatRates) !== hash(after.status.vatRates)) {
    return refusal('DEVICE_STATE_CHANGED', 'Zmieniły się dane fiskalne drukarki. Automatyczne przypisanie paragonu wymaga weryfikacji kierownika.');
  }
  const document = before.counter?.lastDocumentNumber, daily = before.status.receiptsSinceDailyReport;
  if (!Number.isSafeInteger(document) || document < 0 || !Number.isSafeInteger(daily) || daily < 0 ||
      !Number.isSafeInteger(after.counter?.lastDocumentNumber) || after.counter.lastDocumentNumber !== document + 1 ||
      !Number.isSafeInteger(after.status.receiptsSinceDailyReport) || after.status.receiptsSinceDailyReport !== daily + 1) {
    return refusal('COUNTERS_AMBIGUOUS', 'Liczniki drukarki nie wskazują dokładnie jednego zakończonego paragonu tej operacji. Potrzebna jest weryfikacja dokumentu przez kierownika.');
  }
  // Keep the actual time of the later observation. POS separately validates the
  // time window before allowing invoice import; never invent a print timestamp.
  if (!before.clock || !after.clock) return refusal('CLOCK_MISSING', 'Odczyt zegara drukarki jest niepełny. Sprawdź stan ponownie.');
  return { confirmed: true, code: 'CONFIRMED', reason: 'Drukarka potwierdziła zakończenie tej sprzedaży.', receipt: {
    documentNumber: after.counter.lastDocumentNumber, dailyReceiptNumber: after.status.receiptsSinceDailyReport,
    printerUniqueNumber: after.identity.uniqueNumber, printerClockBefore: before.clock, printerClockAfter: after.clock,
    confirmation: 'thermal_status_and_counters',
  } };
}

module.exports = { recoverReceipt };
