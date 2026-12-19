# Профили YouTube и Discord

`buildStrategies(root, luaArgs, hostlists)` возвращает фиксированные профили: сначала порты стратегий Flowseal (`flowseal-*`, см. [auto-strategy.md](auto-strategy.md#flowseal-и-наши-стратегии)), затем три исходных, перечисленных ниже. Каждый профиль — полный массив argv для дочернего `winws2`, без имени exe. Передавайте `args` как массив с `shell: false`. Путь `--chdir=<root>` и аргументы `--lua-init=@<path>` остаются отдельными элементами массива, поэтому пробелы и кириллица не требуют shell-кавычек.

Все варианты используют только встроенные параметры zapret2 v1.0.4 и подключённые приложением `zapret-lib.lua` / `zapret-antidpi.lua`. Дополнительные Lua-файлы не нужны. Встроенные блобы `fake_default_tls` и `fake_default_quic` документированы в v1.0.4; кроме них приложение передаёт три настоящих payload из официального релиза zapret2 v1.0.4 (`files/fake/`, лежат в `resources/zapret2/fake/`, закреплены в `provenance.json` и проверяются перед каждым запуском): `tls_google` (ClientHello www.google.com, 681 байт), `quic_google` (QUIC Initial www.google.com) и `stun` (STUN, 100 байт) — как `--blob=<имя>:@<абсолютный путь>` (`src/engine/blobs.ts`). Голосовой профиль портов Flowseal использует `fake:blob=stun`. Домены задаются сгенерированными файлами `--hostlist=<файл>` (один домен в строке, поддомены учитываются автоматически), а исключения — `--hostlist-exclude=<файл>`; подробности в [services.md](services.md). Пользовательские строки никогда не попадают в argv напрямую. Для голосового Discord используются фильтр протокола `discord,stun`, распознанные payload-типы и его UDP-порты.

| ID | Вариант TLS | QUIC YouTube | Голос Discord |
| --- | --- | --- | --- |
| `balanced-fake` | `fake_default_tls` | `fake_default_quic` | `fake_default_quic` |
| `tls-split` | fake + `multisplit` | больше повторов fake | fake + ограниченный `udplen` |
| `tls-hostfake` | `hostfakesplit` | больше повторов fake | fake + ограниченный `udplen` |

Профили TLS, HTTP и QUIC выбираются по порту и списку доменов, без `--filter-l7` (как у Flowseal); `--filter-l7=discord,stun` остаётся только у голосового профиля. Профили ограничивают TCP обработку портами 443, 2053, 2083, 2087, 2096 и 8443, а UDP — портом 443 и диапазонами Discord voice. TCP-профиль применяет Lua только для TLS к списку доменов (Discord, YouTube и пользовательские сервисы), QUIC-профиль — к доменам YouTube и пользовательских сервисов; из обоих исключены домены из списка исключений. Voice-профиль ограничен L7-протоколами Discord/STUN, соответствующими payload типами и указанными диапазонами UDP портов. Здесь нет широких IPSet правил или автоматических списков.

Наличие профиля не означает, что он подойдёт конкретному провайдеру. Порядок автоматической проверки и выбор рабочего варианта относятся к orchestration слою. Если ни один из готовых профилей не подошёл, оркестратор запускает автоподбор по алгоритму blockcheck2: он подставляет в TLS-профиль другие цепочки `--lua-desync`, подробности в [auto-strategy.md](auto-strategy.md). Результат локального теста параметров не подтверждает успешное сетевое подключение.

## Проверка параметров v1.0.4

В `nfqws2.c` версии v1.0.4 параметр `--dry-run` разбирает командную строку, проверяет списки файлов и init-файлы Lua, выводит `command line parameters verified` и завершает процесс до вызова `win_main`. В Windows `windivert_init` вызывается только из `win_main`, поэтому dry-run не загружает WinDivert и не перехватывает пакеты. Dry-run не исполняет Lua и не подтверждает поведение стратегии по реальному трафику.

При разработке три профиля проверялись вручную через `--dry-run`; в самом приложении и тестах этот параметр не используется.

Источники:

- [zapret2 v1.0.4 manual — параметры профиля и поддерживаемые домены](https://github.com/bol-van/zapret2/blob/v1.0.4/docs/manual.md)
- [zapret2 v1.0.4 source — CLI dry-run и путь запуска winws2](https://github.com/bol-van/zapret2/blob/v1.0.4/nfq2/nfqws.c)
- [Flowseal general (EXP).bat — официальная структура профилей YouTube и Discord](https://github.com/Flowseal/zapret-discord-youtube/blob/main/general%20%28EXP%29.bat)
