#!/bin/sh
# Обновляет IP поддомена DuckDNS. Пустой ip = DuckDNS возьмёт адрес, с которого пришёл запрос.
# Заполни DOMAIN (только имя без .duckdns.org) и TOKEN со страницы duckdns.org.
# Cron (раз в 5 минут):  */5 * * * * /opt/ttw/deploy/duckdns-update.sh >/dev/null 2>&1
DOMAIN="ttwtest"
TOKEN="ЗАМЕНИ_НА_СВОЙ_TOKEN"

curl -fsS "https://www.duckdns.org/update?domains=${DOMAIN}&token=${TOKEN}&ip=" -o /dev/null
