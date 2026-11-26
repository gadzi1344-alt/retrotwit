# ttw

Соцсеть в стиле старого твиттера: чёрно-белый интерфейс, регистрация и вход по логину и паролю, лента, твиты, лайки, комментарии, просмотры и профили. Интерфейс адаптирован для телефонов, планшетов и компьютеров.

## Что внутри

- `server.js`: HTTP-сервер и API. Без внешних зависимостей. База SQLite через встроенный `node:sqlite`, пароли через scrypt, сессии в cookie.
- `public/`: интерфейс (`index.html`, `app.js`).
- `test/`: проверка основных сценариев.
- `scripts/seed-test.js`: создаёт тестовый аккаунт `test` / `test1234`.
- `deploy/`: systemd-сервис, конфиг nginx, скрипт обновления DuckDNS.
- В профиле можно менять имя и загрузить аватар PNG/JPG/WEBP/GIF до 512 КБ.
- Счётчик фиксирует не более одного просмотра конкретного твита от одного аккаунта.
- Лента и открытые страницы обновляются автоматически каждые 30 секунд, без перезагрузки вкладки.
- Админ-панель показывает число пользователей, публикаций, комментариев и просмотров; администратор может задавать красные префиксы перед никами.

Требуется Node.js 22.13 или новее.

## Запуск локально

```bash
npm test           # тесты
npm run seed       # тестовый аккаунт (создаёт data/ttw.db)
npm start          # сервер на http://127.0.0.1:3000
```

## Деплой на VPS (Ubuntu 22.04 / 24.04)

**1. Система и Node.js**

```bash
apt update && apt upgrade -y
apt install -y nginx certbot python3-certbot-nginx ufw curl git
ufw allow OpenSSH && ufw allow 'Nginx Full' && ufw enable

# Node.js 22 (проще всего из NodeSource)
curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
apt install -y nodejs
node --version   # должно быть v22.x или выше
which node       # путь понадобится в ttw.service
```

**2. Пользователь, код и папка с базой**

```bash
useradd --system --home /opt/ttw --shell /usr/sbin/nologin ttw
git clone https://github.com/ТВОЙ_ЛОГИН/ttw-test.git /opt/ttw
mkdir -p /var/lib/ttw
chown -R ttw:ttw /var/lib/ttw
```

Если репозиторий приватный, используй `git clone` с токеном или скопируй файлы через `scp`.

**3. Тестовый аккаунт (по желанию)**

```bash
cd /opt/ttw
sudo -u ttw DATA_DIR=/var/lib/ttw node scripts/seed-test.js
```

**4. Сервис**

Проверь путь к node в `deploy/ttw.service` (строка `ExecStart`), затем установи сервис:

```bash
cp /opt/ttw/deploy/ttw.service /etc/systemd/system/ttw.service
systemctl daemon-reload
systemctl enable --now ttw
systemctl status ttw
curl -s http://127.0.0.1:3000/api/me   # ответ: {"user":null}
```

Для новой установки сначала зарегистрируй свой аккаунт на сайте. Затем добавь в секцию `[Service]` файла `/etc/systemd/system/ttw.service` строку `Environment=ADMIN_USERNAME=твой_логин` (существующий логин в нижнем регистре) и примени настройку:

```bash
systemctl daemon-reload
systemctl restart ttw
```

Если `ADMIN_USERNAME` не задан или такого аккаунта ещё нет при запуске сервера, админ-панель закрыта. После обновления кода новые поля базы добавятся автоматически, существующие аккаунты сохранятся.

**5. DuckDNS**

- На duckdns.org войди через GitHub или Google и создай поддомен, например `ttwtest`.
- Впиши IP своего VPS в поле IP и скопируй token.
- Открой `/opt/ttw/deploy/duckdns-update.sh`, замени `DOMAIN` и `TOKEN`, затем проверь:

```bash
chmod +x /opt/ttw/deploy/duckdns-update.sh
/opt/ttw/deploy/duckdns-update.sh
```

Команда ничего не выводит при успехе. Чтобы проверить, открой `https://ttwtest.duckdns.org` в браузере или выполни `dig +short ttwtest.duckdns.org`. Адрес должен совпасть с IP VPS.

- Добавь обновление в cron (нужно, только если IP VPS может меняться):

```bash
crontab -e
# добавить строку:
*/5 * * * * /opt/ttw/deploy/duckdns-update.sh >/dev/null 2>&1
```

**6. nginx и HTTPS**

Скопируй блок из `deploy/nginx.conf`, замени поддомен, затем:

```bash
nano /etc/nginx/sites-available/ttw      # вставить конфиг
ln -s /etc/nginx/sites-available/ttw /etc/nginx/sites-enabled/
nginx -t && systemctl reload nginx
certbot --nginx -d ttwtest.duckdns.org
```

Готово: сайт открывается по `https://ttwtest.duckdns.org`.

## Обновление кода

```bash
cd /opt/ttw && sudo -u ttw git pull && systemctl restart ttw
```

После обновления открой сайт заново. Новые функции появятся после перезапуска сервиса; для админ-панели сначала задай `ADMIN_USERNAME`.

## Резервная копия базы

База лежит в `/var/lib/ttw/ttw.db`. Скопировать можно командой:

```bash
sqlite3 /var/lib/ttw/ttw.db ".backup '/root/ttw-backup.db'"
```

Если `sqlite3` не установлен: `apt install -y sqlite3`.

## Что доработать перед открытым запуском

- Ограничить частоту попыток входа (сейчас защиты от перебора пароля нет).
- Сделать страницу ошибки и восстановление пароля.
- Перенести сервер и базу на отдельный сервер при росте нагрузки.
