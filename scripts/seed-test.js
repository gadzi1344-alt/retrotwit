'use strict';
// Создаёт тестовый аккаунт test / test1234 и один твит. Запуск:
//   DATA_DIR=/var/lib/ttw node scripts/seed-test.js
const path = require('node:path');
const { openDb, hashPassword } = require('../server');

const dataDir = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const db = openDb(path.join(dataDir, 'ttw.db'));

if (db.prepare('SELECT 1 FROM users WHERE username = ?').get('test')) {
  console.log('Аккаунт test уже существует');
} else {
  db.prepare('INSERT INTO users (username, name, pass_hash, joined) VALUES (?, ?, ?, ?)').run(
    'test',
    'Тестовый пользователь',
    hashPassword('test1234'),
    Date.now()
  );
  db.prepare('INSERT INTO tweets (username, text, ts, views) VALUES (?, ?, ?, 0)').run(
    'test',
    'Привет! Это первый тестовый твит.',
    Date.now()
  );
  console.log('Создан аккаунт: логин test, пароль test1234');
}
db.close();
