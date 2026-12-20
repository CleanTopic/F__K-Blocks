# Сборка и выпуск F__K Blocks

## Windows x64

Для сборки нужны Node.js 22, npm и PowerShell. Выполняйте команды из корня репозитория. Для [macOS](macos.md) используется отдельный сценарий.

```powershell
npm ci
node node_modules/electron/install.js
npm run verify:integrity
npm run typecheck
npm test
npm run lint
npm run format:check
npm run smoke:ui
```

Команда `npm run dev` запускает режим разработки. Для проверки интерфейса `smoke:ui` использует тестовые данные и требует графической сессии. Команда `npm run screenshots` сохраняет локальные снимки в `docs/screenshots/`.

## Переносная сборка с VPN

```powershell
npm run fetch-engines
npm run pin:vpn
npm run build
npm run package:windows
```

Сценарий загрузки проверяет архивы движков по SHA-256. Команда `pin:vpn` фиксирует хеши извлечённых файлов, а сборка включает их в приложение. Не коммитьте локальные хеши VPN из `src/main/integrity.generated.ts`. Готовый комплект появится в `release/`.

## Публикация

1. Обновите [описание релиза](../.github/release-notes.md). Сохраните подстановки `{{ASSET}}`, `{{SHA256}}` и `{{REPO}}`.
2. Выполните `npm version X.Y.Z --no-git-tag-version` и проверьте версию командой `node scripts/release-tag.cjs vX.Y.Z`. Вместо X.Y.Z укажите номер выпуска.
3. Зафиксируйте изменения описания, `package.json` и `package-lock.json`. Создайте аннотированный тег `git tag -a vX.Y.Z -m "F__K Blocks X.Y.Z"` и отправьте его вместе с веткой командой `git push --atomic origin main refs/tags/vX.Y.Z`.
4. Дождитесь завершения [CI](../.github/workflows/ci.yml). Проверьте ZIP, файл SHA-256 и статус на [странице релизов](https://github.com/CleanTopic/F__K-Blocks/releases).

Теги `vX.Y.Z-beta.N` и `vX.Y.Z-rc.N` создают предварительные выпуски. Приложение предлагает только стабильные версии. Правила проверки тегов находятся в [release-tag.cjs](../scripts/release-tag.cjs).
