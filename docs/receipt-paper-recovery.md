# Odzyskanie wydruku po wymianie papieru

Po uzupełnieniu papieru drukarka może dokończyć paragon, choć broker zachował timeout. POS korzysta z istniejącego przycisku „Sprawdź stan sprzedaży” albo „Sprawdź wydruk”. Nowy broker deklaruje `capabilities.receiptRecovery=true`.

`POST /operations/:id/reconcile` dla zaawansowanego paragonu `unknown` wznawia połączenie portu po błędzie wyłącznie w celu odczytu. Zamyka i otwiera port, opróżnia stare dane i wykonuje nowy snapshot pod blokadą brokera. Nie ponawia komend paragonu, zakończenia, cięcia papieru ani płatności.

Potwierdzenie wymaga zapisanego wcześniej pozytywnego `fiscalCloseAcknowledged` tej operacji, tej samej drukarki, zakończonej transakcji w obu odczytach statusu, sprawnego urządzenia, braku błędów, niezmienionego licznika resetów RAM i mapy VAT oraz dokładnego przyrostu obu liczników o jeden względem `before`. Inna nierozstrzygnięta operacja blokuje automatyczne przypisanie. Sama bieżąca flaga TRF nie wystarcza.

Po uzgodnieniu broker trwale zapisuje rzeczywisty snapshot `after`, standardowy dowód `thermal_status_and_counters` i historię rozstrzygnięcia z pierwotnym błędem. Dopiero wtedy zwraca `fiscal_confirmed`. Ponowne sprawdzenie zakończonej operacji zwraca zapisany wynik bez USB. Przy niezgodności stan pozostaje `unknown`, a `receiptRecovery.reason` wyjaśnia blokadę. Nie ma automatycznego anulowania, decyzji operatora podszywającej się pod dowód urządzenia ani zgody na ponowny wydruk.

Zegar `after` oznacza rzeczywisty czas późniejszego odczytu. Nie odtwarzamy z niego fikcyjnej godziny paragonu. Obecny backend POS oddzielnie sprawdza okno czasowe i może potwierdzić zakończenie, pozostawiając import do ROZ zablokowany przy nieustalonej dacie/czasie.

## Aktualizacja

Najpierw zaktualizować lokalny broker: zatrzymać przez „Zamknij.vbs”, podmienić razem `broker-service.js`, `thermal-transport.js`, `thermal-printer.js` i nowy `receipt-recovery.js`, uruchomić przez „Uruchom na nowo.vbs”. Zachować `broker-local.cmd`, cały dziennik `fiscal-operations` i zależności. Następnie wdrożyć powiązaną poprawkę frontendu POS i odświeżyć karty. Nie potrzeba nowych ENV ani migracji.

Testy symulują przerwanie po zamknięciu fiskalnym, timeout przy braku papieru, późne dane portu, restart, ponowne kliknięcie, odmienną drukarkę, niezgodne liczniki, niepotwierdzone zamknięcie oraz błędy USB i trwałego zapisu. Sprawdzenie na fizycznej XL2 Online pozostaje odbiorem po wdrożeniu.
