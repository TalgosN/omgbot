(() => {
  const tg = window.Telegram?.WebApp;
  const $ = (selector) => document.querySelector(selector);
  const number = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 0 });
  const date = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long', timeZone: 'UTC' });
  const decimal = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 });
  const shiftNumber = (value) => Number.isFinite(value) ? number.format(value) : '—';

  tg?.ready();
  tg?.expand();
  tg?.setBackgroundColor('#17112b');
  tg?.setHeaderColor('#17112b');

  function node(tag, value, className) {
    const element = document.createElement(tag);
    if (value !== undefined) element.textContent = value;
    if (className) element.className = className;
    return element;
  }

  function metrics(target, rows) {
    $(target).replaceChildren(...rows.filter(([, value]) => value !== '—').map(([label, value, previous]) => {
      const tile = node('div', undefined, 'year-metric');
      tile.append(node('strong', value), node('small', label));
      const prefix = target === '#teamMetrics' ? '2025 · ' : 'Лидер 2025 · ';
      if (previous != null) tile.append(node('small', prefix + number.format(previous), 'year-previous'));
      return tile;
    }));
  }

  function rankings(target, rows, unit = '') {
    const max = Math.max(1, ...rows.map(({ value }) => value));
    $(target).replaceChildren(...rows.map(({ name, value, previous }) => {
      const row = node('li');
      const bar = node('span', undefined, 'year-bar');
      const fill = node('i');
      bar.setAttribute('aria-hidden', 'true');
      fill.style.width = `${100 * value / max}%`;
      bar.append(fill);
      row.append(node('span', name), node('strong', number.format(value) + unit), bar);
      if (previous != null) row.append(node('small', '2025 · ' + number.format(previous) + unit, 'year-previous'));
      return row;
    }));
  }

  const categories = {
    'Гости и игры': ['Гости', 'M8 5h8c4 0 5 5 6 12 0 3-3 3-5 0l-2-2H9l-2 2c-2 3-5 3-5 0C3 10 4 5 8 5ZM6 10h4M8 8v4m7-1h.1M18 9h.1'],
    'Жизнь клуба': ['Клуб', 'M3 10 12 3l9 7v10H3ZM9 20v-7h6v7'],
    'Заявки и ремонт': ['Заявки', 'M9 5H5v16h14V5h-4M9 3h6v4H9ZM8 14l3 3 5-6'],
    KPI: ['KPI', 'M4 20v-6m7 6V9m7 11V5M3 8l6-5'],
    'Ачивки': ['Ачивки', 'M3 9l4-6h10l4 6-9 12ZM3 9h18M10 3 8 9l4 12 4-12-2-6'],
  };

  function groupName(name) {
    return name?.startsWith('KPI ·') ? 'KPI' : name || 'Номинации';
  }

  function groupButtons(target, items, onSelect) {
    const buttons = items.map(({ name }, index) => {
      const title = groupName(name);
      const [label, path] = categories[title] || [title];
      const button = node('button');
      button.type = 'button';
      button.setAttribute('aria-label', title);
      if (path) {
        const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        const line = document.createElementNS(icon.namespaceURI, 'path');
        icon.setAttribute('viewBox', '0 0 24 24');
        icon.setAttribute('aria-hidden', 'true');
        line.setAttribute('d', path);
        icon.append(line);
        button.append(icon);
      }
      button.append(label);
      button.addEventListener('click', () => {
        buttons.forEach((item) => item.setAttribute('aria-pressed', String(item === button)));
        onSelect(name, index);
      });
      return button;
    });
    target.replaceChildren(...buttons);
    target.hidden = buttons.length < 2;
    buttons[0]?.click();
  }

  function showAwards(team) {
    const groups = $('#awardGroups');
    const collection = $('#yearCollection');
    if (team.collection) {
      collection.querySelector('tbody').replaceChildren(...team.collection.map(({ name, counts }) => {
        const row = node('tr');
        const person = node('th', name);
        person.scope = 'row';
        row.append(person, ...counts.map((count) => node('td', count || '–', count ? '' : 'empty')));
        return row;
      }));
    }
    const select = (name) => {
      collection.hidden = name !== 'Ачивки' || !team.collection?.length;
      const awards = team.awards.filter((award) => award.group === name);
      $('#awardHeading').replaceChildren(groupName(name), node('small', String(awards.length)));
      $('#yearAwards').replaceChildren(...awards.map((award, index) => {
        const row = node('li');
        if (!collection.hidden) row.className = 'year-medal';
        const title = node('span', award.title, 'year-award-title');
        const symbol = node('i', collection.hidden ? ['★', '▶', '♥', '✦'][index % 4] : award.label.split(' ')[0]);
        symbol.setAttribute('aria-hidden', 'true');
        title.prepend(symbol);
        row.append(title, node('strong', award.winner));
        if (award.result) {
          row.append(node('span', award.result));
        } else {
          const label = collection.hidden ? award.label : award.label.split(' ').slice(1).join(' ');
          const unit = label.match(/, ([₽%])$/)?.[1];
          row.append(node('span', label.replace(/, [₽%]$/, '')), node('b', decimal.format(award.value) + (unit ? ' ' + unit : '')));
        }
        if (award.previous != null) {
          row.append(node('small', 'Лидер 2025 · ' + number.format(award.previous), 'year-previous'));
        }
        return row;
      }));
    };
    groupButtons(groups, team.groups || [{ name: undefined }], select);
  }

  function render({ as_of: asOf, team, personal }) {
    $('#yearPeriod').textContent = `1 января — ${date.format(new Date(asOf))}`;
    $('#teamPeriod').textContent = '2026 по ' + date.format(new Date(asOf)) + ' · 2025 по 28 декабря';
    const shiftPeriod = team.shift_period;
    const coverage = shiftPeriod ? 'Shifton по 19 июля · OMG Shift с 20 июля' : '';
    $('#teamShiftPeriod').textContent = coverage;
    $('#teamShiftPeriod').hidden = !shiftPeriod;
    if (personal) {
      $('#personalShiftPeriod').textContent = coverage;
      $('#personalShiftPeriod').hidden = !shiftPeriod;
    }
    metrics('#teamMetrics', [
      ['Брони гостей', 'orders'], ['Анкеты гостей', 'forms'],
      ['Смены', 'shifts'], ['Часы на сменах', 'hours'],
      ['Продления игры', 'extensions'], ['Сертификаты', 'certificates'],
      ['Абонементы', 'subscriptions'], ['Инициативы', 'initiatives'],
    ].map(([label, key]) => [label, shiftNumber(team[key] ?? team.totals?.[key]), team.previous?.[key]]));
    rankings('#yearClubs', team.clubs);
    const previousGames = new Map(team.steam.comparison?.map((game) => [game.name, game.previous]));
    rankings('#yearGames', team.steam.games.map((game) => ({
      ...game, previous: previousGames.get(game.name),
    })), ' ч');
    const steamDates = `с ${date.format(new Date(team.steam.start))} по ${date.format(new Date(team.steam.end))}`;
    $('#steamPeriod').textContent = `${number.format(team.steam.hours)} ч ${steamDates} · 2025 по 1 сентября`;
    $('#yearAwardsPanel').hidden = !team.awards.length;
    showAwards(team);
    if (personal) {
      if (personal.award) {
        $('#personalAwardTitle').textContent = personal.award.title;
        $('#personalAwardResult').textContent = personal.award.result;
        if (personal.award.note) {
          $('#personalAwardNote').textContent = personal.award.note;
          $('#personalAwardNote').hidden = false;
        }
        $('#personalAward').hidden = false;
      }
      const benchmarks = new Map(team.awards.map((award) => [award.label, award.previous]));
      const groups = team.groups || [{ name: 'Твои результаты', labels: [
        ['shifts', 'Смены'], ['hours', 'Часы'], ['reviews', 'Отзывы'], ['extensions', 'Продления игры'],
      ] }];
      groups.forEach(({ name, labels }, index) => {
        const tiles = node('div', undefined, 'year-metrics');
        tiles.id = 'personalGroup' + index;
        const section = node('section', undefined, 'year-view');
        section.append(node('h2', groupName(name), 'year-section'), tiles);
        $('#personalMetrics').append(section);
        metrics('#' + tiles.id, labels.map(([key, label]) => [
          label, Number.isFinite(personal[key]) ? decimal.format(personal[key]) : '—', benchmarks.get(label),
        ]));
        if (name === 'Ачивки') {
          tiles.classList.add('year-medals');
          labels.forEach(([key], i) => {
            const titles = personal.medals?.[key];
            if (!titles?.length) return;
            const list = node('ul', undefined, 'year-titles');
            list.append(...titles.map((title) => node('li', title)));
            tiles.children[i].append(list);
          });
        }
      });
      groupButtons($('#personalGroups'), groups, (name, index) => {
        [...$('#personalMetrics').children].forEach((section, i) => { section.hidden = i !== index; });
        $('#personalShiftPeriod').hidden = !shiftPeriod || name !== 'Жизнь клуба';
      });
    } else {
      $('#personalMessage').textContent = 'Для этого аккаунта в тестовом срезе нет личных результатов. Данные сотрудника можно посмотреть в режиме предпросмотра сотрудника.';
      $('#personalMessage').hidden = false;
    }

    $('#yearMessage').hidden = true;
    $('#yearMessage').setAttribute('role', 'status');
    $('#yearContent').hidden = false;
  }

  const choices = [...document.querySelectorAll('.year-choice')];
  choices.forEach((choice) => {
    choice.addEventListener('click', () => {
      if (choice.parentElement.getBoundingClientRect().top <= 12) {
        $('#yearContent').scrollIntoView({ block: 'start' });
      }
      choices.forEach((option) => {
        const selected = choice === option;
        option.setAttribute('aria-pressed', String(selected));
        document.getElementById(option.getAttribute('aria-controls')).hidden = !selected;
      });
    });
  });

  async function load() {
    try {
      const response = await OmgApp.request('/api/year-review', {
        headers: { 'X-Telegram-Init-Data': tg?.initData || '' },
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.error || 'Не удалось загрузить итоги года.');
      render(payload);
    } catch (error) {
      $('#yearMessage').textContent = error.message || 'Не удалось загрузить итоги года.';
    }
  }

  load();
})();
