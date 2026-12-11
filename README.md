# ApexCRM Dialer

Desktop-звонілка ApexCRM на Electron: вікно дзвінка вебзастосунку в окремій програмі, яка живе в треї й не пропускає вхідні дзвінки, коли вкладка браузера закрита, неактивна чи заморожена.

Одна кодова база на macOS і Windows. План і відкриті питання — у документі «Desktop-звонілка на Electron — план реалізації».

## Запуск

```bash
npm install
npm start            # портал = http://localhost:4200 (ng serve вебзастосунку)
npm run start:portal # портал = https://connect.gitstel.net
```

Адресу порталу можна задати й інакше: `electron . --portal=https://…`, змінна `APEX_PORTAL_URL` або `portalUrl` у `settings.json` у папці даних застосунку.

Перевірка без вебу:

```bash
curl http://127.0.0.1:47821/v1/status
curl -X POST http://127.0.0.1:47821/v1/call/number -H "Content-Type: application/json" -d '{"phone":"15095550100"}'
open "apexcrm-dialer://call/number?phone=15095550100"    # macOS; Windows: start "" "apexcrm-dialer://…"
```

## Збірка інсталяторів

```bash
npm run dist:mac   # release/*.dmg  (тільки на macOS)
npm run dist:win   # release/*.exe  (NSIS)
```

CI збирає обидва за тегом `v*` (версія тега = `version` у `package.json`) і публікує їх у GitHub Releases цього репозиторію. Звідти їх бере кнопка Download у вебі та автооновлення:

- `https://github.com/Kalitsev/ApexCRM-Dialer/releases/latest/download/ApexCRM-Dialer-mac.dmg`
- `https://github.com/Kalitsev/ApexCRM-Dialer/releases/latest/download/ApexCRM-Dialer-Setup.exe`

Workflow лежить у `ci/release.yml`: перенесіть його в `.github/workflows/release.yml`. Релізи мають скачуватись без входу в GitHub (публічний репозиторій). Підпис коду вимкнений, доки немає сертифікатів: список секретів — у заголовку workflow.

## Як влаштовано

| Файл | Що робить |
| --- | --- |
| `src/main/main.ts` | Життєвий цикл: одна копія, трей, deep link, автозапуск, пробудження зі сну |
| `src/main/dialer-window.ts` | Вікно звонілки: завантажує портал, ховається в трей, дозволи, офлайн-екран, вхідний дзвінок |
| `src/main/local-api.ts` | **Усі endpoints** локального сервера `127.0.0.1:47821` |
| `src/main/deep-link.ts` | Розбір `apexcrm-dialer://…` |
| `src/main/tray.ts` | Значок у треї / menu bar і меню |
| `src/main/config.ts` | Порт, адреса порталу, дозволені Origin, розміри вікна, `settings.json` |
| `src/main/updater.ts` | Автооновлення (`electron-updater`) |
| `src/preload/preload.ts` | `window.apexDesktop` для сторінки порталу |
| `src/shared/bridge.ts` | Типи контракту між застосунком і вебом |

### Локальний сервер

| Запит | Тіло | Відповідь |
| --- | --- | --- |
| `GET /v1/status` | — | `{ app, version, bridge, authenticated, userId, inCall }` |
| `POST /v1/call/contact` | `{ contactId, phone?, inboxId?, threadId? }` | `202 { accepted: true }` |
| `POST /v1/call/number` | `{ phone }` | `202 { accepted: true }` |
| `POST /v1/window/show` | — | `200 { accepted: true }` |
| `POST /v1/auth/handoff`, `/v1/auth/logout` | — | `501` — чекає endpoints бекенду (етап 4 плану) |

Помилки: `403` — чужий `Origin` або `Host`, `415` — не JSON, `422` — некоректне тіло, `501 web-bridge-required` — команда потребує підтримки з боку вебу.

Команда дзвінка лише відкриває вікно з вибраним контактом або номером. Дзвінок починається після натискання Call у вікні.

### Два режими вікна

- **bridge** — веб має маршрут `/desktop-dialer` і викликав `window.apexDesktop.ready()`. Вікно компактне (як плаваюче вікно дзвінка у вебі), команди приходять у `apexDesktop.onCommand`.
- **legacy** — веб ще не знає про застосунок (немає `ready()` за 4 с). Застосунок показує весь портал у звичайному вікні, номер передає як розширення Click to Dial: `/communications?clickToDial=…`. Вхідний дзвінок помічає за заголовком вкладки `Incoming call · …`. Дзвінок контакту без номера в цьому режимі недоступний.

Режим legacy тимчасовий: він дає змогу перевіряти застосунок уже зараз і зникне після релізу вебмаршруту.

## Що має зробити веб (ApexCRM-WebApplication)

Вигляд вікна дзвінка не змінюється: веб показує той самий `DialerDialogComponent`, застосунок лише дає йому вікно.

1. Маршрут `/desktop-dialer`: оболонка без бокової панелі, вікно дзвінка на всю площу.
2. При старті, якщо є `window.apexDesktop`: викликати `ready()`, підписатись на `onCommand` → `DialerService.callContact()` / `dialNumber()`.
3. `setWindowMode('full')` на екрані входу, `'compact'` на маршруті звонілки; у compact вікно дзвінка повідомляє свій розмір через `setContentSize`, і вікно застосунку його повторює.
4. `setStatus({ authenticated, userId, inCall })` при зміні сесії та стану дзвінка.
5. `notifyIncoming()` на вхідний дзвінок, `notifyCallEnded()` після завершення; `onPowerResume` → перереєстрація на PBX; кнопка Minimize → `hideWindow()`.
6. У браузері (режим desktop-звонілки): кнопки Call шлють `POST` на `http://127.0.0.1:47821`, браузер не реєструється на PBX, діалог Download, коли застосунок не відповідає.

Типи — у `src/shared/bridge.ts`.

## Ще не зроблено

- Підпис коду й нотаризація. Без них macOS і Windows попереджають при встановленні, а автооновлення на macOS не працює.
- Передача сесії з вебу без окремого входу (`/v1/auth/*`) — потрібні endpoints бекенду. Зараз користувач входить у самому застосунку, сесія зберігається між запусками.
- Ідентифікатори розширення в `EXTENSION_ORIGINS` (`config.ts`).
- Значок для трею macOS у вигляді template-зображення; значки зараз згенеровані з логотипа вебу.
