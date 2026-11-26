'use strict';
const app = document.getElementById('app');
let me = null;          // текущий пользователь или null
let authMode = 'login';
let authErr = '';
let flash = '';         // сообщение об ошибке действия
const viewed = new Set();

async function api(method, url, body) {
  const opts = { method, headers: {} };
  if (body !== undefined) {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  let r;
  try {
    r = await fetch(url, opts);
  } catch {
    throw new Error('Нет связи с сервером');
  }
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || 'Ошибка');
  return data;
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const ICON = {
  heart: '<path d="M12 21s-7.5-4.6-9.6-9.2C.9 8.4 2.7 4 6.8 4c2.2 0 3.8 1.3 5.2 3 1.4-1.7 3-3 5.2-3 4.1 0 5.9 4.4 4.4 7.8C19.5 16.4 12 21 12 21z"/>',
  comment: '<path d="M3 4h18v13H9l-5 4V4z"/>',
  eye: '<path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7S1 12 1 12z"/><circle cx="12" cy="12" r="3"/>',
};
function ic(name, filled) {
  return `<svg width="15" height="15" viewBox="0 0 24 24" fill="${filled ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true">${ICON[name]}</svg>`;
}
const initial = (name) => (name || '?').trim().charAt(0).toUpperCase();
function avClass(name) {
  let h = 0;
  for (const c of String(name)) h = (h * 31 + c.charCodeAt(0)) | 0;
  return Math.abs(h) % 2 ? 'av dark' : 'av';
}
function ago(ts) {
  const s = Math.floor((Date.now() - ts) / 1000);
  if (s < 60) return 'только что';
  if (s < 3600) return Math.floor(s / 60) + ' мин';
  if (s < 86400) return Math.floor(s / 3600) + ' ч';
  return new Date(ts).toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' });
}

// Просмотр считается один раз за загрузку страницы для каждого твита.
function trackViews(ids) {
  ids.filter((id) => !viewed.has(id)).forEach((id) => {
    viewed.add(id);
    api('POST', `/api/tweets/${id}/view`).catch(() => {});
  });
}

function card(t, detail) {
  const mine = me && me.username === t.user;
  return `<article class="tw">
    <div class="${avClass(t.user)}">${esc(initial(t.name))}</div>
    <div class="bd">
      <div class="hd"><a href="#u/${esc(t.user)}"><b>${esc(t.name)}</b></a> <span class="mut">@${esc(t.user)} · ${ago(t.ts)}</span></div>
      <div class="txt ${detail ? '' : 'click'}" ${detail ? '' : `data-act="open" data-id="${t.id}"`}>${esc(t.text)}</div>
      <div class="acts">
        <button class="lnk" data-act="like" data-id="${t.id}" title="Нравится">${ic('heart', t.liked)} ${t.likes}</button>
        <button class="lnk" data-act="open" data-id="${t.id}" title="Ответы">${ic('comment')} ${t.comments}</button>
        <span title="Просмотры">${ic('eye')} ${t.views}</span>
        ${mine ? `<button class="lnk" data-act="del" data-id="${t.id}">удалить</button>` : ''}
      </div>
    </div>
  </article>`;
}

function header() {
  return `<header>
    <a class="logo" href="#">t</a>
    <nav>
      <a href="#">Главная</a>
      <a href="#u/${esc(me.username)}">Профиль</a>
      <button data-act="logout">Выйти</button>
    </nav>
  </header>`;
}

function composer() {
  return `<form class="composer" data-form="tweet">
    <textarea name="text" maxlength="280" placeholder="Что происходит?" required></textarea>
    <div class="row"><span class="mut">до 280 символов</span><button class="solid" type="submit">Твитнуть</button></div>
  </form>`;
}

async function homeView() {
  const { tweets } = await api('GET', '/api/feed');
  trackViews(tweets.map((t) => t.id));
  return composer() + (tweets.length ? tweets.map((t) => card(t, false)).join('') : '<div class="empty">Пока пусто. Напиши первый твит.</div>');
}

async function tweetView(id) {
  const { tweet, comments } = await api('GET', `/api/tweets/${id}`);
  trackViews([tweet.id]);
  const replies = comments.length
    ? comments.map((c) => `<article class="tw" style="padding-left:12px">
        <div class="${avClass(c.user)}" style="width:36px;height:36px;font-size:15px">${esc(initial(c.name))}</div>
        <div class="bd">
          <div class="hd"><a href="#u/${esc(c.user)}"><b>${esc(c.name)}</b></a> <span class="mut">@${esc(c.user)} · ${ago(c.ts)}</span></div>
          <div class="txt">${esc(c.text)}</div>
          ${me && me.username === c.user ? `<button class="lnk" data-act="delc" data-cid="${c.id}">удалить</button>` : ''}
        </div>
      </article>`).join('')
    : '<div class="empty">Ответов пока нет.</div>';
  return card(tweet, true) +
    `<form class="reply" data-form="reply" data-id="${tweet.id}">
      <textarea name="text" maxlength="280" placeholder="Ответить @${esc(tweet.user)}" required></textarea>
      <div class="row" style="margin-top:6px"><span></span><button class="solid" type="submit">Ответить</button></div>
    </form>` + replies;
}

async function profileView(username) {
  const { user, stats, tweets } = await api('GET', `/api/users/${encodeURIComponent(username)}`);
  trackViews(tweets.map((t) => t.id));
  return `<div class="card">
      <div class="row"><div class="${avClass(user.username)}" style="width:72px;height:72px;font-size:30px">${esc(initial(user.name))}</div>
      <span class="mut">с ${new Date(user.joined).toLocaleDateString('ru-RU')}</span></div>
      <div style="margin-top:10px"><div style="font-size:18px"><b>${esc(user.name)}</b></div><div class="mut">@${esc(user.username)}</div></div>
      <div class="stats">
        <span><b>${stats.tweets}</b> твитов</span>
        <span><b>${stats.likes}</b> лайков</span>
        <span><b>${stats.views}</b> просмотров</span>
      </div>
    </div>
    <h2>Твиты</h2>` +
    (tweets.length ? tweets.map((t) => card(t, false)).join('') : '<div class="empty">Твитов пока нет.</div>');
}

function authView() {
  const err = authErr ? `<div class="err">${esc(authErr)}</div>` : '';
  const form = authMode === 'login'
    ? `<form data-form="login">
        <label>Логин</label><input name="username" autocomplete="username" required>
        <label>Пароль</label><input name="password" type="password" autocomplete="current-password" required>
        <div style="margin-top:12px"><button class="solid" type="submit">Войти</button></div>
      </form>`
    : `<form data-form="register">
        <label>Имя</label><input name="name" maxlength="30" required>
        <label>Логин (латиница, цифры, _; 3-15 символов)</label><input name="username" pattern="[a-zA-Z0-9_]{3,15}" autocomplete="username" required>
        <label>Пароль (минимум 4 символа)</label><input name="password" type="password" minlength="4" autocomplete="new-password" required>
        <div style="margin-top:12px"><button class="solid" type="submit">Зарегистрироваться</button></div>
      </form>`;
  return `<header><a class="logo" href="#">t</a></header>
    <div class="tabs">
      <button data-act="tab" data-mode="login" class="${authMode === 'login' ? 'on' : ''}">Вход</button>
      <button data-act="tab" data-mode="register" class="${authMode === 'register' ? 'on' : ''}">Регистрация</button>
    </div>
    <div class="box">${err}${form}</div>`;
}

async function render() {
  try {
    me = (await api('GET', '/api/me')).user;
  } catch {
    me = null;
  }
  if (!me) {
    app.innerHTML = authView();
    return;
  }
  let body;
  try {
    const h = location.hash || '';
    if (h.startsWith('#t/')) body = await tweetView(h.slice(3));
    else if (h.startsWith('#u/')) body = await profileView(h.slice(3));
    else body = await homeView();
  } catch (err) {
    body = `<div class="empty">${esc(err.message)}. <a href="#">На главную</a></div>`;
  }
  const note = flash ? `<div class="err">${esc(flash)}</div>` : '';
  flash = '';
  app.innerHTML = header() + note + body;
}

document.addEventListener('click', async (e) => {
  const el = e.target.closest('[data-act]');
  if (!el) return;
  const act = el.dataset.act;
  try {
    if (act === 'tab') {
      authMode = el.dataset.mode;
      authErr = '';
      return render();
    }
    if (act === 'logout') {
      await api('POST', '/api/logout');
      location.hash = '';
      return render();
    }
    if (act === 'open') {
      location.hash = 't/' + el.dataset.id;
      return;
    }
    if (act === 'like') {
      await api('POST', `/api/tweets/${el.dataset.id}/like`);
      return render();
    }
    if (act === 'del') {
      await api('DELETE', `/api/tweets/${el.dataset.id}`);
      location.hash = '';
      return render();
    }
    if (act === 'delc') {
      await api('DELETE', `/api/comments/${el.dataset.cid}`);
      return render();
    }
  } catch (err) {
    flash = err.message;
    render();
  }
});

document.addEventListener('submit', async (e) => {
  const f = e.target;
  const kind = f.dataset.form;
  if (!kind) return;
  e.preventDefault();
  const d = Object.fromEntries(new FormData(f));
  try {
    if (kind === 'login') {
      await api('POST', '/api/login', d);
      authErr = '';
      location.hash = '';
    } else if (kind === 'register') {
      await api('POST', '/api/register', d);
      authErr = '';
      location.hash = '';
    } else if (kind === 'tweet') {
      await api('POST', '/api/tweets', { text: d.text });
    } else if (kind === 'reply') {
      await api('POST', `/api/tweets/${f.dataset.id}/comments`, { text: d.text });
    }
  } catch (err) {
    if (kind === 'login' || kind === 'register') authErr = err.message;
    else flash = err.message;
  }
  render();
});

window.addEventListener('hashchange', render);
render();
