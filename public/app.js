'use strict';
const app = document.getElementById('app');
let me = null;          // текущий пользователь или null
let authMode = 'login';
let authErr = '';
let flash = '';         // сообщение об ошибке действия
const viewed = new Set();
let focusReply = false;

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
function avatarMarkup(user, extraClass = '') {
  const classes = [avClass(user.username), user.avatar ? 'photo' : '', extraClass].filter(Boolean).join(' ');
  return `<div class="${classes}">${user.avatar ? `<img src="${esc(user.avatar)}" alt="">` : esc(initial(user.name))}</div>`;
}
const prefixMarkup = (prefix) => prefix ? `<span class="prefix">${esc(prefix)}</span> ` : '';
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
    ${avatarMarkup(t)}
    <div class="bd">
      <div class="hd"><a href="#u/${esc(t.user)}"><b>${esc(t.name)}</b></a> <span class="mut">${prefixMarkup(t.prefix)}@${esc(t.user)} · ${ago(t.ts)}</span></div>
      <div class="txt ${detail ? '' : 'click'}" ${detail ? '' : `data-act="open" data-id="${t.id}"`}>${esc(t.text)}</div>
      <div class="acts">
        <button class="lnk" data-act="like" data-id="${t.id}" title="Нравится">${ic('heart', t.liked)} ${t.likes}</button>
        <button class="lnk" data-act="open" data-focus-reply="1" data-id="${t.id}" title="Ответы">${ic('comment')} ${t.comments}</button>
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
      ${me.isAdmin ? '<a href="#admin">Админ-панель</a>' : ''}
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
        ${avatarMarkup(c, 'small')}
        <div class="bd">
          <div class="hd"><a href="#u/${esc(c.user)}"><b>${esc(c.name)}</b></a> <span class="mut">${prefixMarkup(c.prefix)}@${esc(c.user)} · ${ago(c.ts)}</span></div>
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
  const ownProfile = me && me.username === user.username;
  const editProfile = ownProfile ? `<details class="card edit-profile">
      <summary>Редактировать профиль</summary>
      <form data-form="profile">
        <label for="profile-name">Имя</label>
        <input id="profile-name" name="name" maxlength="30" value="${esc(user.name)}" required>
        <label for="profile-avatar">Аватар (PNG, JPG, WEBP или GIF; до 512 КБ)</label>
        <input id="profile-avatar" name="avatar" type="file" accept="image/png,image/jpeg,image/webp,image/gif">
        <label class="check"><input type="checkbox" name="removeAvatar" value="1"> Удалить текущий аватар</label>
        <div class="row"><span></span><button class="solid" type="submit">Сохранить</button></div>
      </form>
    </details>` : '';
  return `<div class="card">
      <div class="row">${avatarMarkup(user, 'profile-avatar')}
      <span class="mut">с ${new Date(user.joined).toLocaleDateString('ru-RU')}</span></div>
      <div style="margin-top:10px"><div style="font-size:18px"><b>${esc(user.name)}</b></div><div class="mut">${prefixMarkup(user.prefix)}@${esc(user.username)}</div></div>
      <div class="stats">
        <span><b>${stats.tweets}</b> твитов</span>
        <span><b>${stats.likes}</b> лайков</span>
        <span><b>${stats.views}</b> просмотров</span>
      </div>
    </div>${editProfile}
    <h2>Твиты</h2>` +
    (tweets.length ? tweets.map((t) => card(t, false)).join('') : '<div class="empty">Твитов пока нет.</div>');
}

async function adminView(search = '') {
  if (!me.isAdmin) throw new Error('Нет доступа к панели администратора');
  const { stats, users } = await api('GET', `/api/admin?q=${encodeURIComponent(search)}`);
  return `<h2>Статистика</h2>
    <div class="admin-stats">
      <div class="card"><b>${stats.users}</b><span>пользователей</span></div>
      <div class="card"><b>${stats.tweets}</b><span>публикаций</span></div>
      <div class="card"><b>${stats.comments}</b><span>комментариев</span></div>
      <div class="card"><b>${stats.views}</b><span>просмотров</span></div>
    </div>
    <h2>Префиксы пользователей</h2>
    <p class="mut admin-help">Префикс отображается красным перед ником. Оставь поле пустым, чтобы убрать его.</p>
    <form class="admin-search" data-form="admin-search">
      <input name="search" maxlength="40" value="${esc(search)}" placeholder="Найти пользователя по имени или нику">
      <button class="solid" type="submit">Найти</button>
    </form>
    ${users.map((user) => `<form class="admin-user" data-form="prefix" data-user="${esc(user.username)}">
      <div class="admin-who"><b>${esc(user.name)}</b><span class="mut">@${esc(user.username)}</span></div>
      <input name="prefix" maxlength="24" value="${esc(user.prefix)}" aria-label="Префикс для ${esc(user.username)}">
      <button class="solid" type="submit">Сохранить</button>
    </form>`).join('') || '<div class="empty">Пользователи не найдены.</div>'}`;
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
    else if (h.startsWith('#admin')) body = await adminView(new URLSearchParams(h.split('?')[1] || '').get('q') || '');
    else body = await homeView();
  } catch (err) {
    body = `<div class="empty">${esc(err.message)}. <a href="#">На главную</a></div>`;
  }
  const note = flash ? `<div class="err">${esc(flash)}</div>` : '';
  flash = '';
  app.innerHTML = header() + note + body;
  if (focusReply) {
    focusReply = false;
    requestAnimationFrame(() => app.querySelector('[data-form="reply"] textarea')?.focus());
  }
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
      focusReply = el.dataset.focusReply === '1';
      const nextHash = '#t/' + el.dataset.id;
      if (location.hash === nextHash) return render();
      location.hash = nextHash;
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
    } else if (kind === 'profile') {
      const file = f.elements.avatar.files[0];
      const payload = { name: d.name };
      if (file) {
        if (!/^image\/(png|jpeg|webp|gif)$/.test(file.type) || file.size > 512 * 1024) {
          throw new Error('Выбери PNG, JPG, WEBP или GIF до 512 КБ');
        }
        payload.avatar = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result);
          reader.onerror = () => reject(new Error('Не удалось прочитать файл'));
          reader.readAsDataURL(file);
        });
      } else if (d.removeAvatar) {
        payload.avatar = null;
      }
      await api('PUT', '/api/profile', payload);
      flash = 'Профиль обновлён';
    } else if (kind === 'prefix') {
      await api('PUT', `/api/admin/users/${encodeURIComponent(f.dataset.user)}/prefix`, { prefix: d.prefix });
      flash = 'Префикс обновлён';
    } else if (kind === 'admin-search') {
      const nextHash = `#admin?q=${encodeURIComponent(d.search || '')}`;
      if (location.hash === nextHash) return render();
      location.hash = nextHash;
      return;
    }
  } catch (err) {
    if (kind === 'login' || kind === 'register') authErr = err.message;
    else flash = err.message;
  }
  render();
});

window.addEventListener('hashchange', render);
render();

// Обновляем открытую ленту и комментарии, не перезагружая вкладку и не мешая вводу.
setInterval(() => {
  const active = document.activeElement;
  const typing = active && active.matches('input, textarea, select, [contenteditable="true"]');
  if (document.visibilityState === 'visible' && !typing) render();
}, 30000);
