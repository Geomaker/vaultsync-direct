# VaultSync Direct

[![Support the project](https://img.shields.io/badge/%E2%9D%A4_Support_the_project-DonationAlerts-F57507?style=for-the-badge)](https://www.donationalerts.com/r/geomaker)

Synchronize your vault directly with your own cloud storage, on desktop and mobile. There is no intermediate server.

[Русская версия](#по-русски)

## Supported storage

- Yandex Disk
- WebDAV over HTTPS
- Dropbox

## Setup

1. Back up your vault.
2. Install and enable the plugin, then open its settings.
3. Choose a cloud and a cloud folder, then connect. Yandex Disk and Dropbox sign in through the browser; WebDAV needs an address, user name and password.
4. Enable synchronization. The first time, you are asked how to fill the vault and shown what will change.

## Disclosures

- **Account required:** you need an account with the chosen storage provider. Their terms, limits and prices apply.
- **Network use:** vault files and sync metadata are sent to the storage you choose. The plugin contacts `cloud-api.yandex.net` and `oauth.yandex.ru` (plus the transfer addresses Yandex returns), `api.dropboxapi.com`, `content.dropboxapi.com` and `www.dropbox.com`, or your WebDAV server.
- **Access:** Yandex Disk can be limited to the app folder or given access to the whole disk, as you choose. Dropbox uses an app folder.
- **Vault access:** the plugin reads, writes and deletes files in your vault in order to synchronize them.
- **Clipboard:** the plugin only writes to it, when you press a copy button (log, export path). It never reads it.
- **Credentials:** tokens and passwords are kept in Obsidian's secret storage. Exported settings do not include them.
- **No telemetry, no ads.**

## Encryption

Optional end-to-end encryption (AES-256-GCM, key derived from your password with PBKDF2). If you lose the password, the encrypted data cannot be recovered.

## Support

The plugin is free. If it helps you, you can [support its development on DonationAlerts](https://www.donationalerts.com/r/geomaker). Donations are voluntary and unlock nothing.

## License

[MIT](LICENSE)

---

## По-русски

Синхронизация хранилища напрямую с вашим облаком на компьютере и телефоне, без промежуточного сервера.

**Облака:** Яндекс Диск, WebDAV по HTTPS, Dropbox.

**Настройка**

1. Сделайте резервную копию хранилища.
2. Установите и включите плагин, откройте его настройки.
3. Выберите облако и папку, подключитесь. Для Яндекс Диска и Dropbox вход идёт через браузер, для WebDAV нужны адрес, имя и пароль.
4. Включите синхронизацию. В первый раз плагин спросит, как заполнить хранилище, и покажет изменения.

**Что важно знать**

- Нужен аккаунт выбранного облака; действуют его условия, лимиты и цены.
- Файлы и служебные данные передаются только в выбранное облако (адреса перечислены выше).
- Для Яндекс Диска можно дать доступ к папке приложения или ко всему диску.
- Плагин читает, изменяет и удаляет файлы хранилища ради синхронизации.
- Плагин только записывает в буфер обмена по кнопкам копирования (журнал, путь экспорта) и не читает его.
- Токены и пароли лежат в защищённом хранилище Obsidian и не попадают в экспорт настроек.
- Телеметрии и рекламы нет.
- Шифрование включается по желанию. Без пароля зашифрованные данные не восстановить.

**Поддержка проекта**

Плагин бесплатный. Если он вам помогает, можно [поддержать разработку на DonationAlerts](https://www.donationalerts.com/r/geomaker). Донаты добровольные и ничего не открывают.
