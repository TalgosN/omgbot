"""Build the 2026 Mini App recap from read-only production sources."""
import json
import logging
import os
import sqlite3
import threading
from collections import Counter, defaultdict
from contextlib import closing
from datetime import date, datetime, time, timedelta
from pathlib import Path
from tempfile import NamedTemporaryFile, TemporaryDirectory
from zoneinfo import ZoneInfo

import records
from kpi_calculator import calculate_monthly_kpi


START = date(2026, 1, 1)
END = date(2026, 12, 31)
OUTPUT = Path('data/year_review_preview.json')
_refresh_lock = threading.Lock()
STEAM_2025 = (
    (555160, 'Pavlov VR', 1462), (503770, 'Elven Assassin', 1286),
    (1533390, 'Gorilla Tag', 1033), (751630, 'After the Fall', 713),
    (448280, 'Job Simulator', 692), (620980, 'Beat Saber', 609),
    (342180, 'Arizona Sunshine', 600),
)

# Labels and winning results from the 2025 recap, pages 3–6.
PREVIOUS = {'orders': 8226, 'forms': 5015, 'shifts': 1652, 'hours': 19332,
            'extensions': 659, 'certificates': 207, 'subscriptions': 39, 'initiatives': 64}
PREVIOUS_CLUBS = {'Ленинский': 2275, 'Марьино': 2267, 'Дмитровка': 1248, 'Каширка': 1294, 'Прокшино': 1142}
PREVIOUS_WINNERS = {'reviews': 152, 'birthdays': 67, 'extensions': 54, 'hours': 2895,
                    'certificate_sales': 89600, 'subscription_sales': 36000, 'doubles': 25}

PERSONAL_ONLY = {'clubs', 'active_months', 'clean_streak', 'kpi_streak', 'stream_months'}

GROUPS = {
    'Гости и игры': [
        ('reviews', 'Отзывы', '«А где тут шестая звезда?»'),
        ('extensions', 'Продления игры', '«Мам, ну ещё пять минут!»'),
        ('certificates', 'Сертификаты', 'Носки отменяются'),
        ('initiatives', 'Одобренные инициативы', 'Генератор «А давайте!»'),
        ('subscriptions', 'Абонементы', '«Мне как обычно»'),
        ('forms', 'Зачётные анкеты', 'Магистр «Вот тут подпись»'),
        ('birthdays', 'Дни рождения', 'Торт уцелел!'),
        ('certificate_sales', 'Продажи сертификатов, ₽', 'Волк с VR-стрит'),
        ('subscription_sales', 'Продажи абонементов, ₽', 'Портал по подписке'),
        ('autosim', 'Отметки #автосим', 'Педаль в пол'),
        ('activations', 'Отметки #активация', 'Кнопка «Пуск»'),
    ],
    'Жизнь клуба': [
        ('shifts', 'Смены', 'Второй дом, первый шлем'),
        ('hours', 'Часы на сменах', 'Батарейка на 101%'),
        ('weekend_shifts', 'Смены в выходные', 'Суббота? Знакомое слово'),
        ('monthly_shifts_peak', 'Рекорд смен за месяц', 'Месяц за два'),
        ('clubs', 'Клубы на сменах', 'VR-гастроли'),
        ('active_months', 'Месяцы со сменами', 'Во всех сезонах сериала'),
        ('doubles', 'Отметки #двойная', 'Вижу вдвойне'),
        ('double_hours', 'Часы по #двойная', 'Двойное комбо'),
        ('shift_reports', 'Отчёты об открытии и закрытии', 'Приём, база!'),
        ('punctual_opens', 'Открытия вовремя', 'Будильник ставит на тебя'),
        ('routines', 'Задачи по чек-листу', 'Финальный босс чек-листа'),
    ],
    'Заявки и ремонт': [
        ('solved_tasks', 'Решённые заявки', '«Уже можно проверять»'),
        ('solved_repairs', 'Выполненные ремонты', 'Шлем снова дышит'),
        ('first_try', 'Решения с первого раза', 'Без кнопки «Повторить»'),
        ('fast_solutions', 'Решения за сутки', 'Быстрее курьера'),
        ('created_repairs', 'Заявки на ремонт', 'Детектив хруста'),
        ('useful_repairs', 'Заявки, по которым всё починили', 'Спасение рядового джойстика'),
    ],
    'KPI': [
        ('kpi_peak', 'Лучший KPI за месяц, %', 'Потолок? Какой потолок?'),
        ('first_places', 'Первые места по KPI', 'Корона по размеру'),
        ('podiums', 'Месяцы в топ-3', 'На пьедестале как дома'),
        ('kpi_streak', 'Месяцы подряд с KPI от 100%', 'Серия без промахов'),
        ('universal_metrics', 'Разные показатели за месяц', 'Все кнопки работают'),
        ('clean_streak', 'Месяцы подряд без штрафов', 'Чистое прохождение'),
        ('stream_months', 'Месяцы со стримом', 'Мам, я в эфире!'),
    ],
    'Ачивки': [
        ('diamond', '💎 Алмаз', 'Алмазный фонд'),
        ('gold', '🥇 Золото', 'Мидас в шлеме'),
        ('silver', '🥈 Серебро', 'Серебра хватит на сервиз'),
        ('bronze', '🥉 Бронза', 'Можно отливать памятник'),
    ],
}


def readonly(path):
    database = sqlite3.connect(path.resolve().as_uri() + '?mode=ro', uri=True)
    database.row_factory = sqlite3.Row
    database.execute('PRAGMA query_only=ON')
    return closing(database)


def canonical_login(value):
    return str(value or '').strip().lstrip('@').casefold()


def full_name(last, first):
    return ' '.join(f'{last or ""} {first or ""}'.split()).casefold()


def ranked(values):
    return sorted(values.items(), key=lambda item: (-item[1], str(item[0])))


def booking_summary(db, bounds):
    rows = db.execute(
        """SELECT DISTINCT booking_number, club FROM booking_orders
           WHERE source='bronix' AND source_present=1 AND active=1
                 AND status='confirmed'
                 AND substr(reservation_at,1,10) BETWEEN ? AND ?""",
        bounds,
    )
    orders, clubs = set(), Counter()
    for number, club in rows:
        orders.add(number)
        clubs[club] += 1
    return {'orders': len(orders), 'clubs': ranked(clubs)}


def identity_maps(db):
    by_login, by_name, display = {}, defaultdict(set), {}
    for row in db.execute('SELECT ID, login, first_name, second_name, nick_name FROM users'):
        login = canonical_login(row['login'])
        if login:
            by_login[login] = row['ID']
        name = full_name(row['second_name'], row['first_name'])
        if name:
            by_name[name].add(row['ID'])
        short = ' '.join(part for part in (
            row['first_name'],
            row['second_name'][:1] + '.' if row['second_name'] else None,
        ) if part)
        display[row['ID']] = (row['nick_name'] or short or login).strip()
    return by_login, by_name, display


def missing_schedule_rows(db, bounds):
    for day, payload in db.execute(
        """SELECT day,payload FROM shift_schedule_cache
           WHERE day BETWEEN ? AND ? AND day >= '2026-07-20' AND payload IS NOT NULL
           AND NOT EXISTS (SELECT 1 FROM shifts WHERE source='omg_shift' AND substr(dt_shift,1,10)=day)""",
        bounds,
    ):
        schedule = json.loads(payload)
        if schedule['date'] != day:
            raise ValueError(f'Invalid cached schedule for {day}')
        for location in schedule['locations']:
            for shift in location['shifts']:
                name = (shift.get('employee') or '').split()
                first = datetime.strptime(shift['start'], '%H:%M')
                last = datetime.strptime(shift['end'], '%H:%M')
                yield {
                    'shift_login': shift.get('telegram'), 'shift_second_name': name[0] if name else '',
                    'shift_first_name': name[1] if len(name) > 1 else '', 'day': day,
                    'club': location['title'].strip(), 'dur': round((last - first).seconds / 3600, 1),
                    'shift_start': shift['start'], 'shift_end': shift['end'],
                }


def read_forms():
    from google.oauth2.service_account import Credentials
    import pygsheets

    credentials = Credentials.from_service_account_file(
        'key/omgbot-430116-e9a4d9c69b7f.json',
        scopes=['https://www.googleapis.com/auth/spreadsheets.readonly'],
    )
    client = pygsheets.authorize(custom_credentials=credentials)
    spreadsheet = client.open_by_key('1vnBz3bKS9z6tfyBncFcUOVT4m0lyWiXdp9G4KNsYdOM')
    worksheet = spreadsheet.worksheet_by_title('База Клиентов')
    by_club = Counter()
    clubs = worksheet.get_col(3, include_tailing_empty=True)
    for index, cell in enumerate(worksheet.get_col(11, include_tailing_empty=False)[1:], 1):
        value = str(cell or '').strip().replace('/', '.')
        if not value:
            continue
        try:
            day = datetime.strptime(value, '%d.%m.%Y').date()
        except ValueError:
            continue
        if day.year == 2026:
            club = str(clubs[index] or '').strip().replace('Мариэль', 'Марьино')
            by_club[day.isoformat(), club] += 1
    if not by_club:
        raise ValueError('No dated 2026 forms returned')
    return by_club


def prepare_database(path, source, bounds, forms):
    # Work only in a private copy. The KPI calculator opens its own connection.
    with closing(sqlite3.connect(path, uri=True)) as work:
        work.row_factory = sqlite3.Row
        work.execute('ATTACH DATABASE ? AS archive', (source.resolve().as_uri() + '?mode=ro',))
        for table in (
            'users', 'afterparty', 'reviews', 'sert', 'abik', 'initiative', 'birthday',
            'penalty', 'kpi_metric_settings', 'kpi_club_weights', 'kpi_monthly_streams',
            'kpi_penalties', 'kpi_custom_goals', 'hashtag_events', 'kpi_month_status',
        ):
            work.execute(f'CREATE TABLE {table} AS SELECT * FROM archive.{table}')
        work.execute('CREATE TABLE anketi (ID INTEGER PRIMARY KEY, dt_ank TEXT, club_ank TEXT)')
        work.executemany(
            'INSERT INTO anketi(dt_ank, club_ank) VALUES (?, ?)',
            (key for key, count in forms.items() for _ in range(count)),
        )
        # Legacy Shifton imports used midnight datetimes without a source tag.
        work.execute(
            """CREATE TABLE shifts AS SELECT * FROM archive.shifts
               WHERE substr(dt_shift,1,10) BETWEEN ? AND ? AND (
                 (substr(dt_shift,1,10) <= '2026-07-19' AND
                  (source='legacy_shifton' OR (source IS NULL AND substr(dt_shift,11)=' 00:00:00')))
                 OR (substr(dt_shift,1,10) >= '2026-07-20' AND source='omg_shift'))""", bounds,
        )
        cached = list(missing_schedule_rows(work, bounds))
        work.executemany(
            """INSERT INTO shifts(shift_login,shift_second_name,shift_first_name,club,dt_shift,
                                   dur,shift_start,shift_end,source)
               VALUES (:shift_login,:shift_second_name,:shift_first_name,:club,:day,
                       :dur,:shift_start,:shift_end,'omg_shift')""", cached,
        )
        work.execute('CREATE TABLE tasks AS SELECT ID,type,status FROM archive.tasks')
        for table, fields, stamp in [
            ('task_events', 'id,task_id,event_type,event_at,actor_login', 'event_at'),
            ('shift_webapp_runs', 'login,action,warning_sent_at,completed_at', 'completed_at'),
        ]:
            work.execute(
                f'CREATE TABLE {table} AS SELECT {fields} FROM archive.{table} '
                f'WHERE substr({stamp},1,10) BETWEEN ? AND ?', bounds,
            )
        work.commit()


def monthly_results(db, path, cutoff):
    saved = dict(db.execute(
        """SELECT period_month,snapshot_json FROM kpi_month_status
           WHERE is_closed=1 AND snapshot_json IS NOT NULL AND period_month BETWEEN ? AND ?""",
        (START.isoformat(), cutoff.isoformat()),
    ))
    month = START
    while month <= cutoff:
        next_month = records._next_month(month)
        last_day = next_month - timedelta(days=1)
        snapshot = saved.get(month.isoformat())
        if snapshot and last_day <= cutoff:
            rows = json.loads(snapshot)['employees']
        else:
            rows = calculate_monthly_kpi(
                month, db_path=path, ensure_schema=False, period_end=min(cutoff, last_day),
            )
        yield month.isoformat(), rows
        month = next_month


def shift_summary(db, identities, employees, forms):
    logins, names, display = identities
    known, by_day = defaultdict(list), defaultdict(list)
    timed = {}
    staff = defaultdict(set)
    monthly = defaultdict(Counter)
    weekends = Counter()
    for row in db.execute('SELECT *, substr(dt_shift,1,10) AS day FROM shifts'):
        login = canonical_login(row['shift_login'])
        name = full_name(row['shift_second_name'], row['shift_first_name'])
        matches = names[name]
        person = logins.get(login) or (next(iter(matches)) if len(matches) == 1 else None)
        if person is None:
            person = login or name
            display.setdefault(person, (row['shift_first_name'] or '').strip())
        day, hours = date.fromisoformat(row['day']), float(row['dur'])
        staff[day.isoformat(), row['club']].add(person)
        period = None
        if row['shift_start'] and row['shift_end']:
            first = datetime.combine(day, time.fromisoformat(row['shift_start']))
            last = datetime.combine(day, time.fromisoformat(row['shift_end']))
            if last < first:
                last += timedelta(days=1)
            if last > first:
                period = (first, last)
                known[person].append(period)
                timed[(person, day, row['club'], hours)] = period
        by_day[person, day].append((row['club'], hours, period))

    shift_hours, shift_counts = Counter(), Counter()
    for person, periods in known.items():
        merged = []
        for first, last in sorted(periods):
            if merged and first < merged[-1][1]:
                merged[-1] = (merged[-1][0], max(last, merged[-1][1]))
            else:
                merged.append((first, last))
        total = sum((last - first).total_seconds() / 3600 for first, last in merged)
        shift_hours[person] += total
        for first, _ in merged:
            monthly[person][first.strftime('%Y-%m')] += 1
            weekends[person] += first.weekday() >= 5
        shift_counts[person] += len(merged)

    for (person, day), records in by_day.items():
        untimed = {
            (club, hours) for club, hours, period in records
            if period is None and (person, day, club, hours) not in timed
        }
        if not untimed:
            continue
        monthly[person][day.strftime('%Y-%m')] += len(untimed)
        weekends[person] += len(untimed) * (day.weekday() >= 5)
        shift_hours[person] += sum(hours for _, hours in untimed)
        shift_counts[person] += len(untimed)

    credits = Counter()
    clubs = defaultdict(set)
    for key, members in staff.items():
        for member in members:
            credits[member] += (forms or {}).get(key, 0) / len(members)
            if key[1] not in ('Коллцентр', 'Другая смена'):
                clubs[member].add(key[1])
    for person in shift_counts:
        employees[person] = {
            'shifts': shift_counts[person],
            'forms': round(credits[person], 2),
            'clubs': len(clubs[person]),
            'active_months': len(monthly[person]),
            'monthly_shifts_peak': max(monthly[person].values()),
            'weekend_shifts': weekends[person],
            'hours': round(shift_hours[person]),
        }

    return sum(shift_counts.values()), round(sum(shift_hours.values()))


def kpi_summary(db, bounds, identities, employees):
    logins, _names, _display = identities
    metrics = {}
    specs = {
        'reviews': ('reviews', 'd_rep', 'SUM(COALESCE(amount, 0))', ''),
        'extensions': ('afterparty', 'dt_rep', 'COUNT(*)', "AND status='Одобрено'"),
        'certificates': ('sert', 'd_rep', 'COUNT(*)', ''),
        'subscriptions': ('abik', 'd_rep', 'COUNT(*)', ''),
        'initiatives': ('initiative', 'dt_rep', 'COUNT(*)', "AND status='Одобрено'"),
        'routines': ('shift_task_instances', 'completed_at', 'COUNT(*)', "AND status='completed'"),
    }
    for metric, (table, field, aggregate, predicate) in specs.items():
        who = 'completed_by_login' if metric == 'routines' else 'who'
        values = Counter()
        for row in db.execute(
            f'SELECT {who} employee, {aggregate} value FROM {table} '
            f'WHERE substr({field},1,10) BETWEEN ? AND ? {predicate} GROUP BY {who}',
            bounds,
        ):
            login = canonical_login(row['employee'])
            values[logins.get(login, login)] += row['value']
        metrics[metric] = {'total': sum(values.values())}
        for person, value in values.items():
            employees.setdefault(person, {})[metric] = value

    return metrics


def steam_summary(db, cutoff):
    source_start, source_end, recorded_days = db.execute(
        """SELECT min(snapshot_date),max(snapshot_date),count(DISTINCT snapshot_date)
           FROM playtime_daily WHERE snapshot_date BETWEEN '2026-01-01' AND ?""",
        (cutoff,),
    ).fetchone()
    games = db.execute(
        """WITH snapshots AS (
               SELECT p.steam_id, p.app_id, a.club_name, p.playtime_minutes,
                      LAG(p.playtime_minutes) OVER (
                        PARTITION BY p.steam_id,p.app_id ORDER BY p.snapshot_date
                      ) previous
               FROM playtime_daily p JOIN accounts a USING(steam_id) JOIN games g USING(app_id)
               WHERE p.snapshot_date BETWEEN '2026-01-01' AND ?
                     AND g.is_approved=1 AND trim(a.club_name)<>''
           )
           SELECT s.app_id, coalesce(nullif(g.official_name,''),g.steam_name) title,
                  SUM(max(s.playtime_minutes - coalesce(s.previous,s.playtime_minutes),0)) minutes,
                  SUM(s.previous IS NOT NULL AND s.playtime_minutes<s.previous) decreases
           FROM snapshots s JOIN games g USING(app_id)
           GROUP BY s.app_id ORDER BY minutes DESC, title""",
        (cutoff,),
    ).fetchall()
    accounts, clubs = db.execute(
        """SELECT count(DISTINCT p.steam_id),count(DISTINCT a.club_name)
           FROM playtime_daily p JOIN accounts a USING(steam_id)
           JOIN games g USING(app_id)
           WHERE p.snapshot_date BETWEEN '2026-01-01' AND ?
                 AND g.is_approved=1 AND trim(a.club_name)<>''""",
        (cutoff,),
    ).fetchone()
    return {
        'start': source_start,
        'end': source_end,
        'days': recorded_days,
        'accounts': accounts,
        'clubs': clubs,
        'minutes': sum(game['minutes'] for game in games),
        'decreases': sum(game['decreases'] for game in games),
        'games': [dict(game) for game in games if game['minutes'] > 0],
    }


def extra_metrics(db, bounds, identities, people, work, path):
    def profile(login):
        key = canonical_login(login)
        return people.setdefault(identities[0].get(key, key), {})

    for table, field in [('sert', 'certificate_sales'), ('abik', 'subscription_sales')]:
        for login, total in db.execute(
            f'SELECT who, sum(bonus) FROM {table} WHERE substr(d_rep,1,10) BETWEEN ? AND ? GROUP BY who', bounds
        ):
            data = profile(login)
            data[field] = data.get(field, 0) + (total or 0)
    tags = {'#др': 'birthdays', '#двойная': 'doubles', '#автосим': 'autosim', '#активация': 'activations'}
    for login, tag, value in db.execute(
        """SELECT telegram, hashtag, value FROM hashtag_events
           WHERE status='applied' AND substr(event_date,1,10) BETWEEN ? AND ?""", bounds
    ):
        if tag in tags:
            data = profile(login)
            key = tags[tag]
            data[key] = data.get(key, 0) + 1
            if tag == '#двойная':
                data['double_hours'] = data.get('double_hours', 0) + (value or 0)
    # A promotion replaces the lower medal. Include the initial collection, too.
    for login, achievement, level in db.execute(
        """SELECT lower(ltrim(trim(employee_login), '@')), achievement_key, max(tier)
           FROM records_achievement_unlocks WHERE substr(unlocked_at,1,10) <= ?
           GROUP BY 1, 2 ORDER BY achievement_key""", (bounds[1],)
    ):
        if achievement not in records.ACHIEVEMENTS_BY_KEY:
            continue
        data = profile(login)
        key = records.TIERS[level - 1]['key']
        titles = data.setdefault('medals', {}).setdefault(key, [])
        titles.append(records.ACHIEVEMENTS_BY_KEY[achievement]['title'])
        data[key] = len(titles)

    stats = {}
    records._collect_taskboard(work, {}, stats)
    records._collect_shift_reports(work, {}, stats)
    for login, row in stats.items():
        for key in ('solved_tasks', 'solved_repairs', 'first_try', 'fast_solutions', 'created_repairs',
                    'useful_repairs', 'shift_reports', 'punctual_opens'):
            profile(login)[key] = int(row[key])

    streaks = Counter()
    for _, rows in monthly_results(work, path, date.fromisoformat(bounds[1])):
        eligible = [r for r in rows if (r.get('shifts') or 0) >= 5]
        current = Counter()
        for row in eligible:
            login = canonical_login(row['login'])
            data = profile(login)
            value = row.get('total_pct') or 0
            rank = 1 + sum((r.get('total_pct') or 0) > value for r in eligible)
            data['kpi_peak'] = max(data.get('kpi_peak', 0), round(100 * value, 2))
            current[login] = streaks[login] + 1 if value >= 1 else 0
            if not row.get('penalties'):
                current[login, 'clean'] = streaks[login, 'clean'] + 1
                data['clean_streak'] = max(data.get('clean_streak', 0), current[login, 'clean'])
            data['kpi_streak'] = max(data.get('kpi_streak', 0), current[login])
            for key, yes in [('first_places', rank == 1), ('podiums', rank <= 3), ('stream_months', row.get('stream'))]:
                data[key] = data.get(key, 0) + int(bool(yes))
            count = sum((row.get(k) or 0) > 0 for k in ('reviews','forms','extensions','certificates','subscriptions','initiatives'))
            data['universal_metrics'] = max(data.get('universal_metrics', 0), count)
        streaks = current


AWARD_STRENGTHS = {
    'reviews': (
        ('«А где тут шестая звезда?»', 'Местная знаменитость', 'Сарафанное VRадио', 'Плюсик в карму', 'О вас уже пишут', 'В титрах у гостей'),
        ('отзыв', 'отзыва', 'отзывов'),
    ),
    'extensions': (
        ('«Мам, ну ещё пять минут!»', 'Заклинатель таймера', 'Финал? Это разминка', 'Ещё катку и домой', 'Повелитель овертайма', 'Кто нажал «Продолжить»?'),
        ('одобренное продление', 'одобренных продления', 'одобренных продлений'),
    ),
    'certificates': (
        ('Главный по «Вааау!»', 'Носки отменяются', 'Санта в VR-шлеме', 'Сюрприз с двумя контроллерами'),
        ('сертификат', 'сертификата', 'сертификатов'),
    ),
    'subscriptions': (
        ('«Мне как обычно»', 'Бумеранг в шлеме', 'Абонемент в Нарнию', 'Свой человек в лобби'),
        ('абонемент', 'абонемента', 'абонементов'),
    ),
    'initiatives': (
        ('«А что, если…»', 'Мозговой штурм в одиночку', 'Генератор «А давайте!»', 'Автор сюжетных поворотов'),
        ('одобренная инициатива', 'одобренные инициативы', 'одобренных инициатив'),
    ),
    'routines': (
        ('Финальный босс чек-листа', 'Галочка, ты не поверишь', 'Укротитель рутины', 'Квесты побочные, герой главный', 'Охотник за галочками', 'Ачивка «Всё по списку»', 'Платина в чек-листе'),
        ('задача по чек-листу', 'задачи по чек-листу', 'задач по чек-листу'),
    ),
    'hours': (
        ('Батарейка на 101%', 'У кого тут бесконечная стамина?', 'Зарядка не требуется', 'Марафон в тапочках'),
        ('час по расписанию', 'часа по расписанию', 'часов по расписанию'),
    ),
    'shifts': (
        ('Хранитель ключей от портала', '«О, снова ты!»', 'Резидент матрицы', 'На спавне как дома'),
        ('смена по расписанию', 'смены по расписанию', 'смен по расписанию'),
    ),
}


def award_result(value, one, few, many):
    last = value % 10
    if 11 <= value % 100 <= 14:
        return f'{value} {many}'
    noun = one if last == 1 else few if 2 <= last <= 4 else many
    return f'{value} {noun}'


AWARD_NOTES = {
    'reviews': 'Шлем уже сняли, а про тебя всё ещё пишут. Спасибо, что так встречаешь гостей!',
    'extensions': 'У тебя даже таймер знает, что «последняя катка» — это ещё минут на тридцать.',
    'certificates': 'Где-то благодаря тебе вместо пары носков подарили целую вселенную.',
    'subscriptions': 'Кажется, пора заводить в клубе полочку для любимых тапочек гостей.',
    'initiatives': 'Спасибо, что говоришь вслух свои «а давайте». С них и начинается самое интересное.',
    'routines': 'Пока гости спасают мир в шлемах, ты спасаешь наш. По одной галочке за раз.',
    'hours': 'Если бы за часы в клубе давали опыт, у тебя бы уже была секретная карта.',
    'shifts': 'Видеть тебя в расписании — как встретить друга в лобби. Сразу спокойнее.',
}


def nominate(employees):
    maxima = {
        metric: max((employee.get(metric) or 0 for employee in employees.values()), default=0)
        for metric in AWARD_STRENGTHS
    }
    used_titles = set()
    ranked_profiles = []
    for data in employees.values():
        strengths = sorted(
            (metric for metric in maxima if data.get(metric)),
            key=lambda metric: data[metric] / maxima[metric],
            reverse=True,
        )
        if not strengths:
            data['award'] = {'title': 'Секретный персонаж', 'result': 'Как же здорово, что ты в нашей пати!'}
            continue
        top = strengths[0]
        ranked_profiles.append((data[top] / maxima[top], data, strengths))

    for _, data, strengths in sorted(ranked_profiles, key=lambda row: row[0], reverse=True):
        for metric in strengths:
            options, units = AWARD_STRENGTHS[metric]
            title = next((name for name in options if name not in used_titles), None)
            if title:
                break
        else:
            metric = strengths[0]
            options, units = AWARD_STRENGTHS[metric]
            title = options[0]

        used_titles.add(title)
        data['award'] = {'title': title, 'result': award_result(data[metric], *units), 'note': AWARD_NOTES[metric]}


def build_snapshot(cutoff, source, steam_path, forms):
    if not START <= cutoff <= END:
        raise ValueError('Expected a 2026 cutoff')
    bounds = START.isoformat(), cutoff.isoformat()
    forms = {key: n for key, n in forms.items() if bounds[0] <= key[0] <= bounds[1]}
    if not forms:
        raise ValueError('No forms within the reporting period')
    with TemporaryDirectory() as folder:
        path = Path(folder) / 'kpi.sqlite'
        prepare_database(path, source, bounds, forms)
        with readonly(source) as db, readonly(path) as work:
            identities = identity_maps(work)
            people = {}
            booking = booking_summary(db, bounds)
            shifts, hours = shift_summary(work, identities, people, forms)
            extra_metrics(db, bounds, identities, people, work, path)
            active = {row['ID'] for row in work.execute('SELECT ID FROM users WHERE status BETWEEN 0 AND 3')}
            kpi = kpi_summary(db, bounds, identities, people)
    with readonly(steam_path) as db:
        steam = steam_summary(db, bounds[1])
    if not steam['start']:
        raise ValueError('Steam tracker has no playtime data')
    game_hours = {game['app_id']: round(game['minutes'] / 60) for game in steam['games']}

    awards = []
    groups = []
    for group, items in GROUPS.items():
        labels = []
        for key, label, title in items:
            values = {}
            for person, stats in people.items():
                if not identities[2].get(person) or (group == 'Ачивки' and person not in active):
                    continue
                values[person] = stats.get(key, 0)
            score = max(values.values(), default=0)
            if score <= 0 and group != 'Ачивки' and key not in PERSONAL_ONLY:
                continue
            labels.append([key, label])
            if key in PERSONAL_ONLY or score <= 0:
                continue
            winners = [identities[2][person].split(' ❀')[0].strip('.') for person in values if values[person] == score]
            awards.append({'group': group, 'title': title, 'winner': ', '.join(winners),
                           'label': label, 'value': score, 'previous': PREVIOUS_WINNERS.get(key)})
        if labels:
            groups.append({'name': group, 'labels': labels})
    employees = {}
    for login, person in identities[0].items():
        if person in active:
            stats = people.get(person, {})
            employees[login] = {
                **stats,
                'shifts': stats.get('shifts', 0),
                'hours': stats.get('hours', 0),
                'reviews': stats.get('reviews', 0),
                'extensions': stats.get('extensions', 0),
            }
    nominate(employees)
    medal_keys = [key for key, _, _ in GROUPS['Ачивки']]
    collection = [
        {'name': identities[2][identities[0][login]].split(' ❀')[0].strip('.'),
         'counts': [data.get(key, 0) for key in medal_keys]}
        for login, data in employees.items()
    ]
    collection.sort(key=lambda row: row['counts'], reverse=True)
    return {
        'as_of': bounds[1],
        'team': {
            'orders': booking['orders'],
            'forms': sum(forms.values()),
            'shifts': shifts,
            'hours': hours,
            'shift_period': {'source': 'Shifton + OMG Shift', 'start': bounds[0], 'end': bounds[1]},
            'clubs': [{'name': name, 'value': value, 'previous': PREVIOUS_CLUBS.get(name)} for name, value in booking['clubs']],
            'steam': {
                'start': steam['start'], 'end': steam['end'], 'hours': round(steam['minutes'] / 60),
                'clubs': steam['clubs'],
                'games': [
                    {'name': game['title'].replace('®', ''), 'value': round(game['minutes'] / 60)}
                    for game in steam['games'][:5]
                ],
                'comparison': [
                    {'name': name, 'previous': value, 'current': game_hours.get(game_id)}
                    for game_id, name, value in STEAM_2025
                ],
            },
            'collection': collection,
            'awards': awards, 'groups': groups, 'previous': PREVIOUS,
            'totals': {k: kpi[k]['total'] for k in ('extensions', 'certificates', 'subscriptions', 'initiatives')},
        },
        'employees': {login: {
            'medals': data.get('medals', {}),
            'award': data['award'], **{key: data.get(key, 0) for group in groups for key, _ in group['labels']}
        } for login, data in employees.items()},
    }


def refresh(output=OUTPUT):
    cutoff = min(datetime.now(ZoneInfo('Europe/Moscow')).date(), END)
    snapshot = build_snapshot(
        cutoff, Path('db/omgbot.sql'),
        Path(os.getenv('STEAMTRACKER_DB_PATH', 'db/steamtracker_v2.db')), read_forms(),
    )
    output.parent.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(dir=output.parent, delete=False) as staged:
        path = Path(staged.name)
    try:
        path.write_text(json.dumps(snapshot, ensure_ascii=False), encoding='utf-8')
        path.replace(output)
    finally:
        path.unlink(missing_ok=True)
    logging.info('Year review updated through %s', cutoff)


def start_year_review_refresh():
    def run():
        if not _refresh_lock.acquire(blocking=False):
            return
        try:
            refresh()
        except Exception:
            logging.exception('Year review refresh failed, keeping previous snapshot')
        finally:
            _refresh_lock.release()

    threading.Thread(target=run, name='year-review', daemon=True).start()


if __name__ == '__main__':
    refresh()
