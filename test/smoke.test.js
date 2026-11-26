'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { createServer, openDb, hashPassword } = require('../server');

test('регистрация, твиты, лайки, комментарии, профиль, выход и вход', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ttw-test-'));
  const bootstrapDb = openDb(path.join(dir, 'ttw.db'));
  bootstrapDb.prepare('INSERT INTO users (username, name, pass_hash, joined) VALUES (?, ?, ?, ?)').run(
    'alice',
    'Алиса',
    hashPassword('secret1'),
    Date.now()
  );
  bootstrapDb.close();
  const server = createServer({ dataDir: dir, adminUsername: 'alice' });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;

  let cookie = '';
  const call = async (method, url, body) => {
    const headers = {};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (cookie) headers.Cookie = cookie;
    const r = await fetch(base + url, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const sc = r.headers.get('set-cookie');
    if (sc) cookie = sc.split(';')[0];
    return { status: r.status, data: await r.json().catch(() => null) };
  };

  try {
    // Гость
    let r = await call('GET', '/api/me');
    assert.strictEqual(r.data.user, null);
    r = await call('POST', '/api/tweets', { text: 'без входа' });
    assert.strictEqual(r.status, 401);

    // Вход существующего администратора.
    r = await call('POST', '/api/login', { username: 'Alice', password: 'secret1' });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.data.user.username, 'alice');
    r = await call('GET', '/api/me');
    assert.strictEqual(r.data.user.name, 'Алиса');
    assert.strictEqual(r.data.user.isAdmin, true);

    // Профиль: имя и изображение.
    const avatar = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/8+0AAAAASUVORK5CYII=';
    r = await call('PUT', '/api/profile', { name: 'Алиса обновлена', avatar });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.data.user.name, 'Алиса обновлена');
    assert.strictEqual(r.data.user.avatar, avatar);
    r = await call('PUT', '/api/profile', { name: 'Алиса' });
    assert.strictEqual(r.data.user.avatar, avatar);

    // Админка и красный префикс.
    r = await call('GET', '/api/admin');
    assert.strictEqual(r.data.stats.users, 1);
    r = await call('PUT', '/api/admin/users/alice/prefix', { prefix: 'ПРО' });
    assert.strictEqual(r.data.prefix, 'ПРО');
    r = await call('GET', '/api/users/alice');
    assert.strictEqual(r.data.user.prefix, 'ПРО');

    r = await call('POST', '/api/register', { name: 'Ещё', username: 'alice', password: 'secret1' });
    assert.strictEqual(r.status, 409);
    r = await call('POST', '/api/register', { name: 'X', username: 'ab', password: 'secret1' });
    assert.strictEqual(r.status, 400);
    r = await call('POST', '/api/register', { name: 'X', username: 'bobby', password: '12' });
    assert.strictEqual(r.status, 400);

    // Твит
    r = await call('POST', '/api/tweets', { text: 'Привет, мир' });
    assert.strictEqual(r.status, 201);
    const id = r.data.tweet.id;
    r = await call('GET', '/api/feed');
    assert.strictEqual(r.data.tweets.length, 1);
    assert.strictEqual(r.data.tweets[0].liked, false);

    // Лайк и отмена
    r = await call('POST', `/api/tweets/${id}/like`);
    assert.deepStrictEqual([r.data.liked, r.data.likes], [true, 1]);
    r = await call('POST', `/api/tweets/${id}/like`);
    assert.deepStrictEqual([r.data.liked, r.data.likes], [false, 0]);
    await call('POST', `/api/tweets/${id}/like`);

    // Просмотры
    await call('POST', `/api/tweets/${id}/view`);
    await call('POST', `/api/tweets/${id}/view`);
    r = await call('GET', `/api/tweets/${id}`);
    assert.strictEqual(r.data.tweet.views, 1);
    assert.strictEqual(r.data.tweet.liked, true);

    // Комментарий
    r = await call('POST', `/api/tweets/${id}/comments`, { text: 'ответ' });
    assert.strictEqual(r.status, 201);
    const cid = r.data.comment.id;
    r = await call('GET', `/api/tweets/${id}`);
    assert.strictEqual(r.data.comments.length, 1);
    assert.strictEqual(r.data.tweet.comments, 1);

    // Профиль
    r = await call('GET', '/api/users/alice');
    assert.strictEqual(r.data.user.name, 'Алиса');
    assert.strictEqual(r.data.stats.tweets, 1);
    assert.strictEqual(r.data.stats.likes, 1);
    assert.strictEqual(r.data.stats.views, 1);

    // Удаление своего ответа
    r = await call('DELETE', `/api/comments/${cid}`);
    assert.strictEqual(r.status, 200);

    // Выход и вход
    r = await call('POST', '/api/logout');
    r = await call('GET', '/api/me');
    assert.strictEqual(r.data.user, null);

    r = await call('POST', '/api/login', { username: 'alice', password: 'wrong' });
    assert.strictEqual(r.status, 401);
    r = await call('POST', '/api/login', { username: 'ALICE', password: 'secret1' });
    assert.strictEqual(r.status, 200);

    // Чужой твит нельзя удалить
    await call('POST', '/api/logout');
    await call('POST', '/api/register', { name: 'Боб', username: 'bob', password: 'secret1' });
    r = await call('GET', '/api/admin');
    assert.strictEqual(r.status, 403);
    r = await call('DELETE', `/api/tweets/${id}`);
    assert.strictEqual(r.status, 403);

    // Свой твит удаляется
    await call('POST', '/api/logout');
    await call('POST', '/api/login', { username: 'alice', password: 'secret1' });
    r = await call('DELETE', `/api/tweets/${id}`);
    assert.strictEqual(r.status, 200);
    r = await call('GET', '/api/feed');
    assert.strictEqual(r.data.tweets.length, 0);

    // Статика
    const page = await fetch(base + '/');
    assert.strictEqual(page.status, 200);
    assert.match(await page.text(), /<title>Твиттер<\/title>/);
    const bad = await fetch(base + '/..%2Fserver.js');
    assert.strictEqual(bad.status, 404);
  } finally {
    server.close();
    server.db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('legacy database migrates and admin cannot be claimed after startup', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ttw-migration-test-'));
  const file = path.join(dir, 'ttw.db');
  const oldDb = new DatabaseSync(file);
  oldDb.exec(`
    CREATE TABLE users (
      username TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      pass_hash TEXT NOT NULL,
      joined INTEGER NOT NULL
    );
  `);
  oldDb.prepare('INSERT INTO users VALUES (?, ?, ?, ?)').run('alice', 'Алиса', hashPassword('secret1'), Date.now());
  oldDb.close();

  const migrated = openDb(file);
  const columns = new Set(migrated.prepare('PRAGMA table_info(users)').all().map((column) => column.name));
  assert.ok(columns.has('avatar'));
  assert.ok(columns.has('prefix'));
  assert.strictEqual(migrated.prepare('SELECT name FROM users WHERE username = ?').get('alice').name, 'Алиса');
  assert.ok(migrated.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'tweet_views'").get());
  migrated.close();

  const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ttw-admin-guard-'));
  const server = createServer({ dataDir: emptyDir, adminUsername: 'newadmin' });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    let r = await fetch(base + '/api/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Admin', username: 'newadmin', password: 'secret1' }),
    });
    assert.strictEqual(r.status, 201);
    r = await fetch(base + '/api/admin', { headers: { Cookie: r.headers.get('set-cookie').split(';')[0] } });
    assert.strictEqual(r.status, 403);
  } finally {
    server.close();
    server.db.close();
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(emptyDir, { recursive: true, force: true });
  }
});
