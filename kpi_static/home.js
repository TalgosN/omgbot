const tg = window.Telegram?.WebApp;
const $ = (selector) => document.querySelector(selector);
let bookingsLoading = false;
let homeData = null;
tg?.ready();
tg?.expand();
if (tg) {
  tg.setHeaderColor('#e9e3f3');
  tg.setBackgroundColor('#e9e3f3');
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;',
  }[char]));
}

function percent(value) { return `${Math.round(Number(value || 0) * 100)}%`; }
function number(value) { return new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 1 }).format(Number(value || 0)); }
function plural(value, one, few, many) {
  const count = Math.abs(Number(value || 0));
  const tail = count % 100;
  const last = count % 10;
  if (tail >= 11 && tail <= 14) return many;
  if (last === 1) return one;
  if (last >= 2 && last <= 4) return few;
  return many;
}
function dateLabel(value) {
  const [year, month, day] = value.split('-').map(Number);
  return new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long', weekday: 'short' })
    .format(new Date(year, month - 1, day));
}
function timeLabel(value) { return value ? value.slice(11, 16) : '??:??'; }
function telegramUsername(value) {
  const username = String(value || '').trim().replace(/^@/, '');
  return /^[A-Za-z0-9_]{5,32}$/.test(username) ? username : '';
}
function guestLabel(value) {
  const count = Number(value || 0);
  const tail = count % 100;
  const last = count % 10;
  const word = tail >= 11 && tail <= 14 ? 'гостей' : last === 1 ? 'гость' : last >= 2 && last <= 4 ? 'гостя' : 'гостей';
  return `${number(count)} ${word}`;
}
function bookingCountLabel(value) {
  const count = Number(value || 0);
  const tail = count % 100;
  const last = count % 10;
  const word = tail >= 11 && tail <= 14 ? 'броней' : last === 1 ? 'бронь' : last >= 2 && last <= 4 ? 'брони' : 'броней';
  return `${count} ${word}`;
}
function bookingIsPast(booking) {
  const boundary = booking.end || booking.start;
  return boundary ? new Date(boundary).getTime() < Date.now() : false;
}
function bookingIsActive(booking) {
  const start = booking.start ? new Date(booking.start).getTime() : NaN;
  const end = booking.end ? new Date(booking.end).getTime() : NaN;
  const now = Date.now();
  return Number.isFinite(start) && Number.isFinite(end) && start <= now && now <= end;
}
function syncTime(value) {
  if (!value) return 'Нет свежих данных';
  return `Обновлено ${new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit' }).format(new Date(value))}`;
}
async function api(path) {
  const response = await OmgApp.request(path, { headers: { 'X-Telegram-Init-Data': tg?.initData || '' } });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || 'Ошибка сервера');
  return payload;
}

function bookingRows(bookings, callcenter = false) {
  if (!bookings.length) return '<div class="booking-empty">Броней нет</div>';
  return `<div class="booking-rows">${bookings.map((booking) => `
    <article class="booking-row${bookingIsPast(booking) ? ' past' : ''}">
      <div class="booking-time">${timeLabel(booking.start)} - ${timeLabel(booking.end)}</div>
      <div class="booking-info">
        <strong>${escapeHtml(booking.format || 'Без формата')}</strong>
        ${callcenter ? `<span>${escapeHtml(booking.club || '')} · ${dateLabel(booking.date)}</span>` : ''}
      </div>
      ${callcenter
    ? `<div><div class="booking-guests">👥 ${guestLabel(booking.participants)}</div><a class="booking-order" href="${escapeHtml(booking.url)}" target="_blank" rel="noopener">№${escapeHtml(booking.number)}</a></div>`
    : `<div class="booking-guests">👥 ${guestLabel(booking.participants)}</div>`}
    </article>
  `).join('')}</div>`;
}

function renderBookings(data) {
  const section = $('#bookingsSection');
  if (data.mode === 'management') {
    section.hidden = true;
    renderClubs(homeData, data);
    return;
  }
  if (data.mode === 'clubs' && !data.groups.length) {
    section.hidden = true;
    return;
  }
  section.hidden = false;
  $('#bookingsFreshness').textContent = syncTime(data.last_synced_at);
  $('#bookingsWarning').hidden = !data.stale;
  $('#bookingsWarning').textContent = data.stale
    ? '⚠️ Данные давно не обновлялись. Показано последнее успешное состояние.'
    : '';

  if (data.mode === 'callcenter') {
    $('#bookingsEyebrow').textContent = 'Ближайшие 21 день';
    $('#bookingsTitle').textContent = 'Без предоплаты';
    $('#bookingsList').className = 'booking-list';
    $('#bookingsList').innerHTML = bookingRows(data.bookings, true);
    return;
  }

  $('#bookingsEyebrow').textContent = 'Сегодня';
  $('#bookingsTitle').textContent = 'Брони клуба';
  $('#bookingsList').className = 'booking-list';
  $('#bookingsList').innerHTML = data.groups.map((group) => `
    <details class="booking-group" open>
      <summary>
        <div><strong>${escapeHtml(group.club)}</strong><span>👥 ${guestLabel(group.participants)}</span></div>
        <div class="booking-count">${bookingCountLabel(group.count)}</div>
      </summary>
      ${bookingRows(group.bookings)}
    </details>
  `).join('');
}

async function loadBookings() {
  if (bookingsLoading) return;
  bookingsLoading = true;
  try {
    renderBookings(await api('/api/bookings/today'));
  } catch (error) {
    if (homeData?.management) {
      renderClubs(homeData);
      $('#clubsWarning').hidden = false;
      $('#clubsWarning').textContent = `Не удалось обновить брони: ${error.message}`;
    } else {
      $('#bookingsSection').hidden = false;
      $('#bookingsWarning').hidden = false;
      $('#bookingsWarning').textContent = `Не удалось обновить брони: ${error.message}`;
    }
  } finally {
    bookingsLoading = false;
  }
}

function renderPersonal(data) {
  if (data.role === 3) return;
  $('#personalSection').hidden = false;
  const kpi = data.personal_kpi;
  $('#personalSummary').innerHTML = `
    <a class="summary-tile clickable-card" href="/kpi"><span>KPI за месяц</span><strong>${kpi ? percent(kpi.total_pct) : '—'}</strong></a>
    <a class="summary-tile clickable-card" href="/shift"><span>Смен за месяц</span><strong>${kpi ? number(kpi.shifts) : '0'}</strong></a>
  `;
  $('#kpiModuleText').textContent = kpi
    ? `${number(kpi.shifts)} смен · KPI ${percent(kpi.total_pct)}`
    : 'Открыть доску KPI';
  $('#shiftModuleText').textContent = data.upcoming_shifts.length
    ? `${dateLabel(data.upcoming_shifts[0].date)} · ${data.upcoming_shifts[0].club}`
    : 'Ближайших смен нет';
  $('#shiftList').innerHTML = data.upcoming_shifts.length
    ? data.upcoming_shifts.map((shift) => `
      <a class="shift-card clickable-card shift-link" href="/shift">
        <div><strong>${escapeHtml(shift.club)}</strong><span>${dateLabel(shift.date)}</span></div>
        <small>${number(shift.duration)} ч</small>
      </a>
    `).join('')
    : '<div class="empty-card">Ближайших смен в расписании нет</div>';
}

function renderManagement(data) {
  const summary = data.management;
  if (!summary) return;
  $('#managementSection').hidden = false;
  $('#managementSummary').innerHTML = `
    <a class="summary-tile clickable-card" href="/kpi"><span>Средний KPI</span><strong>${percent(summary.average_pct)}</strong></a>
    <a class="summary-tile clickable-card" href="/kpi"><span>В рейтинге</span><strong>${summary.participants}</strong></a>
    <a class="summary-tile clickable-card" href="/kpi"><span>Красная зона</span><strong>${summary.red_zone}</strong></a>
    <a class="summary-tile clickable-card" href="/problems"><span>Проблемы</span><strong>${summary.problems.work}</strong><small>в работе</small></a>
    <a class="summary-tile clickable-card" href="/problems"><span>Проверка</span><strong>${summary.problems.review}</strong><small>ждут решения</small></a>
    <a class="summary-tile clickable-card" href="/kpi"><span>Штрафы</span><strong>${summary.active_penalties}</strong></a>
  `;
  $('#problemModuleText').textContent = `${summary.problems.work} в работе · ${summary.problems.review} на проверке`;
  if (data.role === 3) {
    $('#kpiModuleText').textContent = `Средний KPI ${percent(summary.average_pct)}`;
  }
}

function managementTaskState(task) {
  if (task.status === 'completed') return { label: 'Выполнено', className: 'completed', icon: '✓' };
  if (task.status === 'skipped') return { label: 'Пропущено', className: 'skipped', icon: '—' };
  if (task.overdue) return { label: 'Просрочено', className: 'overdue', icon: '!' };
  if (task.status === 'in_progress') return { label: 'В работе', className: 'progress', icon: '●' };
  return { label: `до ${timeLabel(task.due_at)}`, className: 'pending', icon: '○' };
}

function renderManagementShiftTasks(data) {
  const section = $('#homeTasksSection');
  const dashboard = data.task_dashboard || { total: 0, completed: 0, groups: [] };
  $('#homeTasksTitle').textContent = 'Выполнение задач';
  $('#homeTasksCount').textContent = `${dashboard.completed} / ${dashboard.total}`;
  $('#homeTasksCount').classList.toggle('warning', dashboard.overdue > 0);
  if (!dashboard.groups.length) {
    $('#homeTasksList').innerHTML = '<div class="home-task-empty">На сегодня задач нет <b>✓</b></div>';
    section.hidden = false;
    return;
  }
  const progress = dashboard.total ? Math.round(dashboard.completed / dashboard.total * 100) : 0;
  $('#homeTasksList').innerHTML = `
    <div class="home-task-overall"><span><b>Готово ${dashboard.completed} из ${dashboard.total}</b><small>${dashboard.overdue ? `Просрочено: ${dashboard.overdue}` : 'Выполнение по клубам'}</small></span><strong>${progress}%</strong><i style="--task-progress:${progress}%"></i></div>
    ${dashboard.groups.map((group) => `
      <details class="home-task-group${group.overdue ? ' overdue' : ''}">
        <summary>
          <span><strong>${escapeHtml(group.title)}</strong>${group.overdue ? `<small>Просрочено в ${group.overdue} ${plural(group.overdue, 'клубе', 'клубах', 'клубах')}</small>` : (group.skipped ? `<small>Пропущено: ${group.skipped}</small>` : '')}</span>
          <b>${group.completed}/${group.total}</b><i>⌄</i>
        </summary>
        <div class="home-task-clubs">${group.clubs.map((task) => {
    const taskState = managementTaskState(task);
    const actor = task.completed_by_name || task.completed_by_login || '';
    const body = `<i>${taskState.icon}</i><span><strong>${escapeHtml(task.club)}</strong><small>${taskState.label}${actor ? ` · ${escapeHtml(actor)}` : ''}</small></span>${task.status === 'completed' && task.media_count ? '<b>Отчёт →</b>' : ''}`;
    return task.status === 'completed'
      ? `<a class="home-task-club ${taskState.className}" href="/shift/tasks?task=${task.id}">${body}</a>`
      : `<div class="home-task-club ${taskState.className}">${body}</div>`;
  }).join('')}</div>
      </details>`).join('')}
    <a class="home-task-more" href="/shift/tasks">Все задачи и история →</a>`;
  section.hidden = false;
}

function renderShiftTasks(data) {
  if (data.role >= 2) {
    renderManagementShiftTasks(data);
    return;
  }
  const section = $('#homeTasksSection');
  const summary = data.shift_tasks || { count: 0, items: [] };
  if (!summary.count) {
    section.hidden = true;
    return;
  }
  const items = summary.items || [];
  $('#homeTasksCount').textContent = summary.overdue
    ? `${summary.count} · просрочено: ${summary.overdue}`
    : `${summary.count} ${plural(summary.count, 'задача', 'задачи', 'задач')}`;
  $('#homeTasksList').innerHTML = items.map((task) => {
    const taskClass = task.overdue
      ? 'overdue'
      : task.due_soon
        ? 'due-soon'
        : task.status === 'in_progress'
          ? 'progress'
          : 'pending';
    const taskStatus = task.overdue
      ? 'Просрочена'
      : task.due_soon
        ? 'Срок скоро'
        : task.status === 'in_progress'
          ? 'В работе'
          : `до ${timeLabel(task.due_at)}`;
    return `<a class="home-task-card ${taskClass}" href="/shift/tasks?task=${task.id}">
      <i class="home-task-marker"></i>
      <span class="home-task-copy"><strong>${escapeHtml(task.title)}</strong><span>${escapeHtml(task.club)} · до ${timeLabel(task.due_at)}</span></span>
      <b class="home-task-status">${taskStatus}</b>
    </a>`;
  }).join('') + (summary.count > items.length
    ? `<a class="home-task-more" href="/shift/tasks">Показать все задачи · ещё ${summary.count - items.length}</a>`
    : '');
  section.hidden = false;
}

function renderClubs(data, bookingsData = null) {
  if (!data?.clubs.length) return;
  $('#clubsSection').hidden = false;
  $('#clubsFreshness').textContent = bookingsData
    ? syncTime(bookingsData.last_synced_at)
    : 'Брони загружаются…';
  $('#clubsWarning').hidden = !bookingsData?.stale;
  $('#clubsWarning').textContent = bookingsData?.stale
    ? '⚠️ Данные броней давно не обновлялись. Показано последнее успешное состояние.'
    : '';
  const groups = new Map(
    (bookingsData?.groups || []).map((group) => [group.club, group]),
  );
  const clubs = [...data.clubs].sort((left, right) => {
    const statusOrder = Number(left.status === 'Открыт') - Number(right.status === 'Открыт');
    if (statusOrder) return statusOrder;
    const leftProblems = Number(left.problems.work) + Number(left.problems.review);
    const rightProblems = Number(right.problems.work) + Number(right.problems.review);
    return rightProblems - leftProblems || left.club.localeCompare(right.club, 'ru');
  });
  $('#clubList').innerHTML = clubs.map((club) => {
    const opened = club.status === 'Открыт';
    const contacts = club.on_shift_contacts?.length
      ? club.on_shift_contacts
      : (club.on_shift || []).map((name) => ({ name, login: '' }));
    const people = contacts.length
      ? contacts.map((person) => person.name).join(', ')
      : 'Никого';
    const peopleLinks = contacts.length ? contacts.map((person) => {
      const username = telegramUsername(person.login);
      return username
        ? `<a class="shift-person" href="https://t.me/${username}" data-telegram-username="${username}">${escapeHtml(person.name)} <i>↗</i></a>`
        : `<span class="shift-person static">${escapeHtml(person.name)}</span>`;
    }).join('') : '<span class="shift-person-empty">Никого</span>';
    const group = groups.get(club.club) || {
      count: 0, participants: 0, bookings: [],
    };
    const activeBooking = group.bookings.some(bookingIsActive);
    const bookingStatus = bookingsData
      ? `<span class="club-booking-status ${activeBooking ? 'active' : 'empty'}">${activeBooking ? '● Есть бронь' : '● Нет брони'}</span>`
      : '<span class="club-booking-status loading">Брони…</span>';
    return `
      <details class="club-card">
        <summary>
          <div class="club-head">
            <h3>${escapeHtml(club.club)}</h3>
            <div class="club-live-statuses">
              <span class="club-status ${opened ? 'open' : 'closed'}">● ${escapeHtml(club.status || 'Статус неизвестен')}</span>
              ${bookingStatus}
            </div>
          </div>
          <div class="club-overview">
            <div class="club-shift-summary" title="${escapeHtml(people)}">
              <span>На смене</span>
              <strong class="shift-people-list">${peopleLinks}</strong>
            </div>
          </div>
          <div class="club-meta">
            <div><span>Брони</span><strong>${bookingsData ? bookingCountLabel(group.count) : '—'}</strong></div>
            <a class="club-problems-link" href="/problems?club=${encodeURIComponent(club.club)}"><span>Проблемы ↗</span><strong>${club.problems.work} · 👀 ${club.problems.review}</strong></a>
          </div>
          <div class="club-expand">${bookingsData ? (group.count ? 'Показать брони' : 'Броней на сегодня нет') : 'Брони загружаются…'} <span>›</span></div>
        </summary>
        ${bookingsData ? bookingRows(group.bookings) : ''}
      </details>
    `;
  }).join('');
}

async function load() {
  try {
    const [me, data] = await Promise.all([api('/api/me'), api('/api/home')]);
    homeData = data;
    window.OmgDesktop?.setUser(me);
    document.querySelector('main').classList.toggle('home-management', Boolean(data.management));
    $('#userBadge').textContent = me.role_name;
    $('#yearReviewLink').hidden = !data.year_review_preview;
    $('#welcomeTitle').textContent = `Привет, ${me.name}`;
    $('#welcomeDate').textContent = new Intl.DateTimeFormat('ru-RU', {
      day: 'numeric', month: 'long', year: 'numeric',
    }).format(new Date());
    renderPersonal(data);
    renderManagement(data);
    renderShiftTasks(data);
    renderClubs(data);
    await loadBookings();
  } catch (error) {
    $('#homeError').hidden = false;
    $('#homeError').textContent = error.message;
  }
}

load();
setInterval(loadBookings, 60 * 1000);
document.addEventListener('click', (event) => {
  if (event.target.closest('.club-problems-link')) event.stopPropagation();
  const link = event.target.closest('[data-telegram-username]');
  if (!link) return;
  event.preventDefault();
  event.stopPropagation();
  const url = `https://t.me/${link.dataset.telegramUsername}`;
  if (tg?.openTelegramLink) tg.openTelegramLink(url);
  else window.open(url, '_blank', 'noopener');
});
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) loadBookings();
});
