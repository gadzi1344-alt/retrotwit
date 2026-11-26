'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createServer } = require('../server');

test('регистрация, твиты, лайки, комментарии, профиль, выход и вход', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ttw-test-'));
  const server = createServer({ dataDir: dir });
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

    // Регистрация
    r = await call('POST', '/api/register', { name: 'Алиса', username: 'Alice', password: 'secret1' });
    assert.strictEqual(r.status, 201);
    assert.strictEqual(r.data.user.username, 'alice');
    r = await call('GET', '/api/me');
    assert.strictEqual(r.data.user.name, 'Алиса');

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
