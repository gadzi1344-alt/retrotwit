'use strict';
// ttw: сервер соцсети. Без внешних зависимостей: http, node:sqlite, node:crypto.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const PUBLIC_DIR = path.join(__dirname, 'public');
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const COOKIE_SECURE = process.env.COOKIE_SECURE === '1';
const SESSION_DAYS = 30;
const USERNAME_RE = /^[a-z0-9_]{3,15}$/;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function openDb(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS users (
      username TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      pass_hash TEXT NOT NULL,
      joined INTEGER NOT NULL,
      avatar TEXT,
      prefix TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      username TEXT NOT NULL REFERENCES users(username) ON DELETE CASCADE,
      created INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS tweets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL REFERENCES users(username) ON DELETE CASCADE,
      text TEXT NOT NULL,
      ts INTEGER NOT NULL,
      views INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS likes (
      tweet_id INTEGER NOT NULL REFERENCES tweets(id) ON DELETE CASCADE,
      username TEXT NOT NULL REFERENCES users(username) ON DELETE CASCADE,
      PRIMARY KEY (tweet_id, username)
    );
    CREATE TABLE IF NOT EXISTS comments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tweet_id INTEGER NOT NULL REFERENCES tweets(id) ON DELETE CASCADE,
      username TEXT NOT NULL REFERENCES users(username) ON DELETE CASCADE,
      text TEXT NOT NULL,
      ts INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS tweet_views (
      tweet_id INTEGER NOT NULL REFERENCES tweets(id) ON DELETE CASCADE,
      username TEXT NOT NULL REFERENCES users(username) ON DELETE CASCADE,
      viewed_at INTEGER NOT NULL,
      PRIMARY KEY (tweet_id, username)
    );
    CREATE INDEX IF NOT EXISTS idx_tweets_user ON tweets(username);
    CREATE INDEX IF NOT EXISTS idx_comments_tweet ON comments(tweet_id);
  `);
  // Add the new profile columns to existing databases without losing user data.
  const userColumns = new Set(db.prepare('PRAGMA table_info(users)').all().map((column) => column.name));
  if (!userColumns.has('avatar')) db.exec('ALTER TABLE users ADD COLUMN avatar TEXT');
  if (!userColumns.has('prefix')) db.exec("ALTER TABLE users ADD COLUMN prefix TEXT NOT NULL DEFAULT ''");
  return db;
}

// Пароли: scrypt с солью. Хранится "соль:хэш".
function hashPassword(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(pw, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}
function checkPassword(pw, stored) {
  const [salt, hash] = String(stored).split(':');
  const test = crypto.scryptSync(pw, salt, 64);
  return crypto.timingSafeEqual(Buffer.from(hash, 'hex'), test);
}

// В базе хранится хэш токена сессии, а не сам токен.
const hashToken = (t) => crypto.createHash('sha256').update(t).digest('hex');

function parseCookies(req) {
  const out = {};
  (req.headers.cookie || '').split(';').forEach((part) => {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  });
  return out;
}
function sessionCookie(token, maxAge) {
  return `sid=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${COOKIE_SECURE ? '; Secure' : ''}`;
}

function send(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readJson(req, maxBytes = 16384) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    let tooLarge = false;
    req.on('data', (c) => {
      size += c.length;
      if (size > maxBytes) {
        tooLarge = true;
        chunks.length = 0;
        reject(new HttpError(413, 'Слишком большой запрос'));
      } else if (!tooLarge) {
        chunks.push(c);
      }
    });
    req.on('end', () => {
      if (tooLarge) return;
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new HttpError(400, 'Некорректный JSON'));
      }
    });
    req.on('error', reject);
  });
}

const cleanText = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const publicUser = (u) => ({
  username: u.username,
  name: u.name,
  joined: u.joined,
  avatar: u.avatar || null,
  prefix: u.prefix || '',
});
const toInt = (s) => {
  const n = Number(s);
  if (!Number.isInteger(n) || n <= 0) throw new HttpError(400, 'Некорректный id');
  return n;
};

function validateAvatar(value) {
  if (value === null || value === '') return null;
  if (typeof value !== 'string' || value.length > 720 * 1024) {
    throw new HttpError(400, 'Аватар должен быть изображением размером до 512 КБ');
  }
  const match = value.match(/^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/]+={0,2})$/);
  if (!match) throw new HttpError(400, 'Поддерживаются PNG, JPG, WEBP и GIF');
  const bytes = Buffer.from(match[2], 'base64');
  const validImage =
    (match[1] === 'image/png' &&
      bytes.length >= 8 &&
      bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) ||
    (match[1] === 'image/jpeg' && bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) ||
    (match[1] === 'image/gif' &&
      bytes.length >= 6 &&
      ['GIF87a', 'GIF89a'].includes(bytes.subarray(0, 6).toString('ascii'))) ||
    (match[1] === 'image/webp' &&
      bytes.length >= 12 &&
      bytes.subarray(0, 4).toString('ascii') === 'RIFF' &&
      bytes.subarray(8, 12).toString('ascii') === 'WEBP');
  if (
    !bytes.length ||
    bytes.length > 512 * 1024 ||
    !validImage ||
    bytes.toString('base64').replace(/=+$/, '') !== match[2].replace(/=+$/, '')
  ) {
    throw new HttpError(400, 'Аватар должен быть изображением размером до 512 КБ');
  }
  return `data:${match[1]};base64,${match[2]}`;
}

// Общий запрос твита. Первый параметр: логин текущего пользователя (для поля liked).
const TWEET_SQL = `SELECT t.id, t.username, t.text, t.ts, t.views, u.name, u.avatar, u.prefix,
    (SELECT COUNT(*) FROM likes l WHERE l.tweet_id = t.id) AS likes,
    (SELECT COUNT(*) FROM comments c WHERE c.tweet_id = t.id) AS comments,
    (SELECT COUNT(*) FROM likes l WHERE l.tweet_id = t.id AND l.username = ?) AS liked
  FROM tweets t JOIN users u ON u.username = t.username`;

function fmtTweet(r) {
  return {
    id: r.id,
    user: r.username,
    name: r.name,
    avatar: r.avatar || null,
    prefix: r.prefix || '',
    text: r.text,
    ts: r.ts,
    views: r.views,
    likes: r.likes,
    comments: r.comments,
    liked: r.liked > 0,
  };
}
function fmtComment(r) {
  return {
    id: r.id,
    user: r.username,
    name: r.name,
    avatar: r.avatar || null,
    prefix: r.prefix || '',
    text: r.text,
    ts: r.ts,
  };
}

function createServer({ dataDir = DATA_DIR, adminUsername = process.env.ADMIN_USERNAME || '' } = {}) {
  const db = openDb(path.join(dataDir, 'ttw.db'));
  const configuredAdmin = String(adminUsername).trim().toLowerCase();
  // Fail closed if the configured admin account does not exist at server startup.
  const adminAccountExists = Boolean(
    configuredAdmin && db.prepare('SELECT 1 FROM users WHERE username = ?').get(configuredAdmin)
  );
  const isAdmin = (username) => adminAccountExists && username === configuredAdmin;

  function getViewer(req) {
    const sid = parseCookies(req).sid;
    if (!sid) return null;
    const row = db
      .prepare(
        `SELECT u.username, u.name, u.joined, u.avatar, u.prefix, s.created
         FROM sessions s JOIN users u ON u.username = s.username
         WHERE s.token_hash = ?`
      )
      .get(hashToken(sid));
    if (!row || row.created < Date.now() - SESSION_DAYS * 864e5) return null;
    return { ...publicUser(row), isAdmin: isAdmin(row.username) };
  }

  function startSession(res, username) {
    const token = crypto.randomBytes(32).toString('hex');
    db.prepare('INSERT INTO sessions (token_hash, username, created) VALUES (?, ?, ?)').run(
      hashToken(token),
      username,
      Date.now()
    );
    res.setHeader('Set-Cookie', sessionCookie(token, SESSION_DAYS * 86400));
  }

  function getTweet(id, vname) {
    return db.prepare(`${TWEET_SQL} WHERE t.id = ?`).get(vname, id);
  }

  function serveStatic(pathname, res) {
    const rel = pathname === '/' ? 'index.html' : decodeURIComponent(pathname).replace(/^\/+/, '');
    const file = path.normalize(path.join(PUBLIC_DIR, rel));
    if (
      !file.startsWith(PUBLIC_DIR + path.sep) ||
      !fs.existsSync(file) ||
      fs.statSync(file).isDirectory()
    ) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Не найдено');
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Content-Security-Policy':
        "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'",
    });
    fs.createReadStream(file).pipe(res);
  }

  async function api(req, res, url) {
    const p = url.pathname;
    const m = req.method;
    const viewer = getViewer(req);
    const vname = viewer ? viewer.username : '';
    const need = () => {
      if (!viewer) throw new HttpError(401, 'Нужно войти в аккаунт');
      return viewer;
    };

    // --- аккаунты ---
    if (m === 'GET' && p === '/api/me') {
      return send(res, 200, { user: viewer });
    }

    if (m === 'POST' && p === '/api/register') {
      const b = await readJson(req);
      const username = cleanText(b.username, 100).toLowerCase();
      const name = cleanText(b.name, 30);
      const password = typeof b.password === 'string' ? b.password : '';
      if (!USERNAME_RE.test(username)) throw new HttpError(400, 'Логин: 3-15 символов, латиница, цифры или _');
      if (!name) throw new HttpError(400, 'Укажи имя');
      if (password.length < 4 || password.length > 200) throw new HttpError(400, 'Пароль: от 4 до 200 символов');
      if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(username)) {
        throw new HttpError(409, 'Такой логин уже занят');
      }
      db.prepare('INSERT INTO users (username, name, pass_hash, joined) VALUES (?, ?, ?, ?)').run(
        username,
        name,
        hashPassword(password),
        Date.now()
      );
      startSession(res, username);
      const row = db.prepare('SELECT username, name, joined, avatar, prefix FROM users WHERE username = ?').get(username);
      return send(res, 201, { user: { ...publicUser(row), isAdmin: isAdmin(username) } });
    }

    if (m === 'POST' && p === '/api/login') {
      const b = await readJson(req);
      const row = db
        .prepare('SELECT username, name, joined, avatar, prefix, pass_hash FROM users WHERE username = ?')
        .get(cleanText(b.username, 100).toLowerCase());
      if (!row || typeof b.password !== 'string' || !checkPassword(b.password, row.pass_hash)) {
        throw new HttpError(401, 'Неверный логин или пароль');
      }
      startSession(res, row.username);
      return send(res, 200, { user: { ...publicUser(row), isAdmin: isAdmin(row.username) } });
    }

    if (m === 'POST' && p === '/api/logout') {
      const sid = parseCookies(req).sid;
      if (sid) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(sid));
      res.setHeader('Set-Cookie', sessionCookie('', 0));
      return send(res, 200, { ok: true });
    }

    // --- профиль ---
    if (m === 'PUT' && p === '/api/profile') {
      const v = need();
      const b = await readJson(req, 768 * 1024);
      const name = cleanText(b.name, 30);
      if (!name) throw new HttpError(400, 'Укажи имя');
      const current = db.prepare('SELECT avatar FROM users WHERE username = ?').get(v.username);
      const avatar = Object.hasOwn(b, 'avatar') ? validateAvatar(b.avatar) : current.avatar;
      db.prepare('UPDATE users SET name = ?, avatar = ? WHERE username = ?').run(name, avatar, v.username);
      const row = db.prepare('SELECT username, name, joined, avatar, prefix FROM users WHERE username = ?').get(v.username);
      return send(res, 200, { user: { ...publicUser(row), isAdmin: isAdmin(v.username) } });
    }

    // --- панель администратора ---
    if (m === 'GET' && p === '/api/admin') {
      const v = need();
      if (!isAdmin(v.username)) throw new HttpError(403, 'Нет доступа к панели администратора');
      const stats = db.prepare(
        `SELECT
           (SELECT COUNT(*) FROM users) AS users,
           (SELECT COUNT(*) FROM tweets) AS tweets,
           (SELECT COUNT(*) FROM comments) AS comments,
           (SELECT COALESCE(SUM(views), 0) FROM tweets) AS views`
      ).get();
      const search = cleanText(url.searchParams.get('q') || '', 40);
      const users = search
        ? db.prepare(
            `SELECT username, name, joined, prefix FROM users
             WHERE username LIKE ? OR name LIKE ? ORDER BY joined DESC LIMIT 100`
          ).all(`%${search}%`, `%${search}%`)
        : db.prepare(
            'SELECT username, name, joined, prefix FROM users ORDER BY joined DESC LIMIT 100'
          ).all();
      return send(res, 200, { stats, users, search });
    }

    const mp = p.match(/^\/api\/admin\/users\/([^/]+)\/prefix$/);
    if (mp && m === 'PUT') {
      const v = need();
      if (!isAdmin(v.username)) throw new HttpError(403, 'Нет доступа к панели администратора');
      const username = decodeURIComponent(mp[1]).toLowerCase();
      const target = db.prepare('SELECT username FROM users WHERE username = ?').get(username);
      if (!target) throw new HttpError(404, 'Пользователь не найден');
      const b = await readJson(req);
      const prefix = cleanText(b.prefix, 24);
      db.prepare('UPDATE users SET prefix = ? WHERE username = ?').run(prefix, username);
      return send(res, 200, { username, prefix });
    }

    // --- лента и твиты ---
    if (m === 'GET' && p === '/api/feed') {
      const rows = db.prepare(`${TWEET_SQL} ORDER BY t.ts DESC LIMIT 100`).all(vname);
      return send(res, 200, { tweets: rows.map(fmtTweet) });
    }

    if (m === 'POST' && p === '/api/tweets') {
      const v = need();
      const b = await readJson(req);
      const text = cleanText(b.text, 280);
      if (!text) throw new HttpError(400, 'Пустой твит');
      const info = db
        .prepare('INSERT INTO tweets (username, text, ts, views) VALUES (?, ?, ?, 0)')
        .run(v.username, text, Date.now());
      return send(res, 201, { tweet: fmtTweet(getTweet(Number(info.lastInsertRowid), vname)) });
    }

    const mt = p.match(/^\/api\/tweets\/([^/]+)(?:\/(view|like|comments))?$/);
    if (mt) {
      const id = toInt(mt[1]);
      const action = mt[2];
      const exists = db.prepare('SELECT username FROM tweets WHERE id = ?').get(id);

      if (!action && m === 'GET') {
        const tweet = getTweet(id, vname);
        if (!tweet) throw new HttpError(404, 'Твит не найден');
        const comments = db
          .prepare(
            `SELECT c.id, c.username, c.text, c.ts, u.name, u.avatar, u.prefix
             FROM comments c JOIN users u ON u.username = c.username
             WHERE c.tweet_id = ? ORDER BY c.ts ASC`
          )
          .all(id)
          .map(fmtComment);
        return send(res, 200, { tweet: fmtTweet(tweet), comments });
      }

      if (!action && m === 'DELETE') {
        const v = need();
        if (!exists) throw new HttpError(404, 'Твит не найден');
        if (exists.username !== v.username) throw new HttpError(403, 'Можно удалять только свои твиты');
        db.prepare('DELETE FROM tweets WHERE id = ?').run(id);
        return send(res, 200, { ok: true });
      }

      if (action === 'view' && m === 'POST') {
        const v = need();
        if (!exists) throw new HttpError(404, 'Твит не найден');
        const inserted = db
          .prepare('INSERT OR IGNORE INTO tweet_views (tweet_id, username, viewed_at) VALUES (?, ?, ?)')
          .run(id, v.username, Date.now());
        if (inserted.changes > 0) db.prepare('UPDATE tweets SET views = views + 1 WHERE id = ?').run(id);
        const row = db.prepare('SELECT views FROM tweets WHERE id = ?').get(id);
        return send(res, 200, { views: row.views });
      }

      if (action === 'like' && m === 'POST') {
        const v = need();
        if (!exists) throw new HttpError(404, 'Твит не найден');
        const had = db
          .prepare('SELECT 1 FROM likes WHERE tweet_id = ? AND username = ?')
          .get(id, v.username);
        if (had) db.prepare('DELETE FROM likes WHERE tweet_id = ? AND username = ?').run(id, v.username);
        else db.prepare('INSERT INTO likes (tweet_id, username) VALUES (?, ?)').run(id, v.username);
        const count = db.prepare('SELECT COUNT(*) AS n FROM likes WHERE tweet_id = ?').get(id).n;
        return send(res, 200, { liked: !had, likes: count });
      }

      if (action === 'comments' && m === 'POST') {
        const v = need();
        if (!exists) throw new HttpError(404, 'Твит не найден');
        const b = await readJson(req);
        const text = cleanText(b.text, 280);
        if (!text) throw new HttpError(400, 'Пустой ответ');
        const info = db
          .prepare('INSERT INTO comments (tweet_id, username, text, ts) VALUES (?, ?, ?, ?)')
          .run(id, v.username, text, Date.now());
        const row = db
          .prepare(
            `SELECT c.id, c.username, c.text, c.ts, u.name, u.avatar, u.prefix
             FROM comments c JOIN users u ON u.username = c.username WHERE c.id = ?`
          )
          .get(Number(info.lastInsertRowid));
        return send(res, 201, { comment: fmtComment(row) });
      }

      throw new HttpError(405, 'Метод не поддерживается');
    }

    const mc = p.match(/^\/api\/comments\/([^/]+)$/);
    if (mc && m === 'DELETE') {
      const v = need();
      const id = toInt(mc[1]);
      const row = db.prepare('SELECT username FROM comments WHERE id = ?').get(id);
      if (!row) throw new HttpError(404, 'Ответ не найден');
      if (row.username !== v.username) throw new HttpError(403, 'Можно удалять только свои ответы');
      db.prepare('DELETE FROM comments WHERE id = ?').run(id);
      return send(res, 200, { ok: true });
    }

    // --- профиль ---
    const mu = p.match(/^\/api\/users\/([^/]+)$/);
    if (mu && m === 'GET') {
      const uname = decodeURIComponent(mu[1]).toLowerCase();
      const u = db.prepare('SELECT username, name, joined, avatar, prefix FROM users WHERE username = ?').get(uname);
      if (!u) throw new HttpError(404, 'Пользователь не найден');
      const tweets = db
        .prepare(`${TWEET_SQL} WHERE t.username = ? ORDER BY t.ts DESC LIMIT 100`)
        .all(vname, u.username)
        .map(fmtTweet);
      const stats = db
        .prepare(
          `SELECT
             (SELECT COUNT(*) FROM tweets WHERE username = ?) AS tweets,
             (SELECT COUNT(*) FROM likes l JOIN tweets t ON t.id = l.tweet_id WHERE t.username = ?) AS likes,
             (SELECT COALESCE(SUM(views), 0) FROM tweets WHERE username = ?) AS views`
        )
        .get(u.username, u.username, u.username);
      return send(res, 200, { user: publicUser(u), stats, tweets });
    }

    throw new HttpError(404, 'Не найдено');
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      if (url.pathname.startsWith('/api/')) await api(req, res, url);
      else serveStatic(url.pathname, res);
    } catch (err) {
      if (err instanceof HttpError) return send(res, err.status, { error: err.message });
      console.error(err);
      if (!res.headersSent) send(res, 500, { error: 'Внутренняя ошибка' });
    }
  });
  server.db = db;
  return server;
}

module.exports = { createServer, openDb, hashPassword };

if (require.main === module) {
  const port = Number(process.env.PORT) || 3000;
  // Слушаем только localhost: снаружи трафик идёт через nginx с HTTPS.
  createServer().listen(port, '127.0.0.1', () => {
    console.log(`ttw запущен на 127.0.0.1:${port}, данные: ${DATA_DIR}`);
  });
}
