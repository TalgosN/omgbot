import sqlite3
import pytz
from telebot import *
from constants import *
import pygsheets
from datetime import datetime, timedelta
import pandas as pd
import requests
import json
import math
from permissions import ROLE_OWNER, role_of
import sql_scripts
from sheets import *
import random
import os
import re
import time
from collections import Counter
from contextlib import closing
from threading import Lock
from itertools import zip_longest
from kpi_calculator import (
    calculate_monthly_kpi,
    compare_with_sheet,
    get_active_custom_goal_by_hashtag,
    import_sheet_penalty,
    initialize_kpi_calculation_schema,
    initialize_shift_time_schema,
    mirror_legacy_penalty,
    set_monthly_stream,
)


# Словари
action = {'#продление':'afterparty', '#инициатива':'initiative'}
bonus = {'#серт':'sert', '#абик':'abik'}

KPI_SUCCESS = "success"
KPI_REMOTE_SUCCESS = "remote_success"
KPI_IGNORED = "ignored"
KPI_INVALID = "invalid"
KPI_ERROR = "error"
KPI_SAVED_ERROR = "saved_error"

NUMBER_RE = re.compile(r"^\s*([0-9]+(?:[,.][0-9]+)?)(?=\s|$)")
HASHTAG_LINE_RE = re.compile(r"^\s*(#[^\W_][\w-]*)(?:[ \t]+(.*))?$", re.UNICODE)
MAX_HASHTAGS_PER_MESSAGE = 10
LEGACY_BIRTHDAY_AMOUNT = 500
HASHTAG_RULES_CACHE_SECONDS = 60
_hashtag_rules_cache = {}
_hashtag_rules_cache_until = 0.0
LOCAL_HASHTAG_RULES = (
    {'hashtag': '#др', 'type': 'fixed_bonus', 'valueUnit': 'rubles', 'amount': LEGACY_BIRTHDAY_AMOUNT},
    {'hashtag': '#двойная', 'type': 'double_hours', 'valueUnit': 'hours'},
    {'hashtag': '#автосим', 'type': 'message_bonus', 'valueUnit': 'rubles'},
    {'hashtag': '#активация', 'type': 'message_bonus', 'valueUnit': 'rubles'},
)


def hashtags_local_only():
    return os.getenv('HASHTAGS_LOCAL_ONLY', 'false').strip().lower() in ('1', 'true', 'yes', 'on')

# ==========================================
# 1. ЗАГРУЗКА И ВЫГРУЗКА ДАННЫХ И СМЕН
# ==========================================

_ank_lock = Lock()
ANK_OVERLAP = 250
ANK_FULL_INTERVAL = 7 * 86400


def _ank_rows(worksheet, start):
    # Read only ID, club and date in one request. Keep empty rows aligned.
    pairs, dates = worksheet.get_values_batch([
        f'B{start}:C{worksheet.rows}', f'K{start}:K{worksheet.rows}',
    ])
    if not dates or not pairs:
        raise ValueError('Пустой ответ из базы клиентов')
    data = pd.DataFrame([
        (pair[0] if pair else '', pair[1] if len(pair) > 1 else '', cell[0] if cell else '')
        for pair, cell in zip_longest(pairs, dates, fillvalue=[])
    ], columns=['ID', 'Club', 'Date'])
    data['Club'] = data['Club'].str.replace('Мариэль', 'Марьино', case=False, regex=False)
    dates = data['Date'].astype('string').str.strip().str.replace('/', '.', regex=False)
    data['Date'] = pd.to_datetime(dates, format='%d.%m.%Y', errors='coerce')
    return data


def read_ank_table(*, full=False, db_path='db/omgbot.sql'):
    with _ank_lock, closing(sqlite3.connect(db_path)) as conn:
        conn.execute("""CREATE TABLE IF NOT EXISTS anketi (
            ID INTEGER PRIMARY KEY AUTOINCREMENT, id_ank integer, dt_ank date, club_ank varchar(50)
        )""")
        conn.execute("""CREATE TABLE IF NOT EXISTS anketi_sync (
            id INTEGER PRIMARY KEY, last_row INTEGER, checked_at INTEGER, full_at INTEGER
        )""")
        state_sql = 'SELECT last_row, checked_at, full_at FROM anketi_sync WHERE id=1'
        state = conn.execute(state_sql).fetchone()
        last, checked, complete = state or (0, 0, 0)
        now = int(time.time())
        if not full and state and 0 <= now - checked < 60:
            return

        client = pygsheets.authorize(service_file='key/omgbot-430116-e9a4d9c69b7f.json')
        sheet = client.open_by_key('1vnBz3bKS9z6tfyBncFcUOVT4m0lyWiXdp9G4KNsYdOM')
        worksheet = sheet.worksheet_by_title('База Клиентов')
        start = 1 if full or not state or now - complete >= ANK_FULL_INTERVAL else max(1, last - ANK_OVERLAP + 1)
        if worksheet.rows < last:
            raise ValueError('Размер базы клиентов уменьшился, архив сохранён')
        data = _ank_rows(worksheet, start)
        if start > 1:
            # An insertion or sort above the window can shift the entire tail.
            anchor = conn.execute(
                'SELECT sheet_row, date(dt_ank), club_ank FROM anketi '
                'WHERE sheet_row >= ? ORDER BY sheet_row LIMIT 1', (start,),
            ).fetchone()
            if anchor and anchor[0] - start < len(data):
                row = data.iloc[anchor[0] - start]
                if (str(row.Date)[:10], row.Club) != anchor[1:]:
                    start = 1
                    data = _ank_rows(worksheet, start)
        rows = [
            (start + row.Index, row.ID, str(row.Date), row.Club)
            for row in data.dropna(subset=['Date']).itertuples()
        ]
        if not rows or rows[-1][0] < last:
            raise ValueError('Неполная выгрузка анкет, архив сохранён')

        # Never hold a SQLite write lock while waiting for Google.
        with conn:
            conn.execute('BEGIN IMMEDIATE')
            if conn.execute(state_sql).fetchone() != state:
                return
            if 'sheet_row' not in {r[1] for r in conn.execute('PRAGMA table_info(anketi)')}:
                conn.execute('ALTER TABLE anketi ADD COLUMN sheet_row INTEGER')
            conn.execute('CREATE UNIQUE INDEX IF NOT EXISTS anketi_sheet_row ON anketi(sheet_row)')
            conn.execute('CREATE INDEX IF NOT EXISTS anketi_day_club ON anketi(date(substr(dt_ank,1,10)), club_ank)')
            if not state:
                if len(rows) < conn.execute('SELECT COUNT(*) FROM anketi').fetchone()[0]:
                    raise ValueError('Выгрузка меньше локального архива анкет')
                conn.execute('DELETE FROM anketi WHERE sheet_row IS NULL')
            # Some source IDs are missing or repeated. Each sheet row is one form.
            conn.executemany("""INSERT INTO anketi(sheet_row,id_ank,dt_ank,club_ank)
                VALUES (?,?,?,?) ON CONFLICT(sheet_row) DO UPDATE SET
                id_ank=excluded.id_ank, dt_ank=excluded.dt_ank, club_ank=excluded.club_ank
                WHERE id_ank IS NOT excluded.id_ank OR dt_ank IS NOT excluded.dt_ank
                   OR club_ank IS NOT excluded.club_ank""", rows)
            conn.execute('INSERT OR REPLACE INTO anketi_sync VALUES (1,?,?,?)',
                         (rows[-1][0], now, now if start == 1 else complete))
        return data


def write_data(data, table, sheet):
    rows = [
        ['' if value is None else value for value in row]
        for row in data
    ]
    row_width = len(rows[0]) if rows else 0
    if any(len(row) != row_width for row in rows):
        raise ValueError(f'Cannot write non-rectangular data to {table}/{sheet}')

    c = pygsheets.authorize(service_file='key/omgbot-430116-e9a4d9c69b7f.json')
    sh = c.open(table)
    wks = sh.worksheet_by_title(sheet)
    old_rows = wks.rows
    sheet_range_prefix = f"'{sheet.replace(chr(39), chr(39) * 2)}'!"
    clear_ranges = []

    if rows:
        # extend=True не даёт выгрузке оборваться, когда данных стало больше,
        # чем строк в текущей сетке Google Sheets.
        wks.update_values('A2', rows, extend=True)

        last_data_row = len(rows) + 1
        if row_width < 6:
            start_column = chr(ord('A') + row_width)
            clear_ranges.append(
                f'{sheet_range_prefix}{start_column}2:F{last_data_row}'
            )

        if old_rows > last_data_row:
            clear_ranges.append(
                f'{sheet_range_prefix}A{last_data_row + 1}:F{old_rows}'
            )
    elif old_rows >= 2:
        clear_ranges.append(f'{sheet_range_prefix}A2:F{old_rows}')

    if clear_ranges:
        c.sheet.values_batch_clear(sh.id, clear_ranges)

def fetch_omg_shift_rows(start_date):
    """Сначала целиком получает окно расписания, не изменяя локальную БД."""
    schedule_list = []
    seen_shifts = set()
    end_date = start_date + pd.DateOffset(days=14)
    from rasp import fetch_schedule_range_from_api
    response = fetch_schedule_range_from_api(
        start_date.strftime('%Y-%m-%d'),
        end_date.strftime('%Y-%m-%d'),
    )
    if not response.get("ok"):
        raise RuntimeError(
            f"OMG Shift не вернул расписание за диапазон: "
            f"{response.get('error', 'invalid_response')}"
        )

    for day in response.get("days", []):
        date_iso = day.get("date")
        for loc in day.get("locations", []):
            club = loc.get("title", "Неизвестно")
            for shift in loc.get("shifts", []):
                emp_name = shift.get("employee", "Неизвестно")
                start_t = shift.get("start")
                end_t = shift.get("end")

                t1 = datetime.strptime(start_t, "%H:%M")
                t2 = datetime.strptime(end_t, "%H:%M")
                if t2 < t1:
                    t2 += timedelta(days=1)
                dur = round((t2 - t1).total_seconds() / 3600, 1)

                parts = emp_name.split()
                s_name = parts[0] if len(parts) > 0 else emp_name
                f_name = parts[1] if len(parts) > 1 else ""
                telegram = str(shift.get("telegram") or "").strip()
                if telegram and not telegram.startswith("@"):
                    telegram = f"@{telegram}"
                shift_key = (s_name, f_name, date_iso, club, start_t, end_t, telegram.lower())
                if shift_key in seen_shifts:
                    continue
                seen_shifts.add(shift_key)
                schedule_list.append([
                    s_name, f_name, date_iso, club, dur, telegram or None,
                    start_t, end_t,
                ])

    return schedule_list


def read_shifts():
    """Синхронизирует смены в режиме 'скользящего окна' (7 дней назад, 7 вперед)."""
    today = pd.Timestamp.now(tz='Europe/Moscow')
    start_date = today - pd.DateOffset(days=7)
    start_str = start_date.strftime("%Y-%m-%d")

    schedule_list = fetch_omg_shift_rows(start_date)

    conn = sqlite3.connect('db/omgbot.sql')
    try:
        with conn:
            cur = conn.cursor()
            cur.execute('CREATE TABLE IF NOT EXISTS shifts (shift_second_name varchar(50), shift_first_name varchar(50), dt_shift date, club varchar(50), dur REAL, source varchar(30), shift_login varchar(50), shift_start TEXT, shift_end TEXT)')
            initialize_shift_time_schema(connection=conn)
            cur.execute(
                "DELETE FROM shifts WHERE dt_shift >= ? AND source = 'omg_shift'",
                (start_str,),
            )
            cur.executemany(
                "INSERT INTO shifts (shift_second_name, shift_first_name, dt_shift, club, dur, shift_login, shift_start, shift_end, source) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'omg_shift')",
                schedule_list,
            )
            cur.close()
    finally:
        conn.close()

    return pd.DataFrame(
        [row[:5] for row in schedule_list],
        columns=['shift_second_name', 'shift_first_name', 'dt_shift', 'club', 'dur'],
    )

def sql_select(command):
    conn = sqlite3.connect('db/omgbot.sql')
    cur = conn.cursor()
    cur.execute(command)
    a = cur.fetchall()
    cur.close()
    conn.close()
    return a

# ==========================================
# 2. ВСПОМОГАТЕЛЬНЫЕ ФУНКЦИИ ХЕШТЕГОВ
# ==========================================

def get_user_club_today(username, date_iso=None):
    """Определяет клуб сотрудника по API расписания на указанную дату или сегодня."""
    today_iso = date_iso or datetime.now(pytz.timezone('Europe/Moscow')).strftime('%Y-%m-%d')
    if hashtags_local_only():
        conn = sqlite3.connect('db/omgbot.sql')
        try:
            clubs = conn.execute(
                '''SELECT DISTINCT trim(club) FROM shifts
                   WHERE date(substr(dt_shift, 1, 10))=date(?)
                     AND lower(ltrim(trim(shift_login), '@'))=?
                     AND trim(COALESCE(club, ''))<>'' ''',
                (today_iso, str(username or '').strip().lstrip('@').lower()),
            ).fetchall()
            return clubs[0][0] if len(clubs) == 1 else None
        except sqlite3.OperationalError as error:
            print(f'Не удалось определить клуб из локального расписания: {error}')
            return None
        finally:
            conn.close()
    headers = {"Authorization": f"Bearer {SHIFTON_API_TOKEN}"}
    try:
        resp = requests.get(f"{SHIFTON_API_URL}/api/bot/schedule?date={today_iso}", headers=headers, timeout=5).json()
        if resp.get("ok"):
            for loc in resp.get("locations", []):
                club_name = loc.get("title", "Неизвестно")
                for shift in loc.get("shifts", []):
                    # API отдает телеграм с @ или без, подстраховываемся:
                    api_tg = shift.get("telegram", "").lower().strip()
                    if api_tg == username.lower() or api_tg == f"@{username.lower()}":
                        return club_name
    except Exception as e:
        print(f"Ошибка получения расписания: {e}")
    return None


def ensure_hashtag_events_table():
    conn = sqlite3.connect('db/omgbot.sql')
    try:
        with conn:
            conn.execute(
                '''
                CREATE TABLE IF NOT EXISTS hashtag_events (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    telegram TEXT NOT NULL,
                    hashtag TEXT NOT NULL,
                    value REAL,
                    value_unit TEXT,
                    comment TEXT NOT NULL DEFAULT '',
                    event_date DATE NOT NULL,
                    club TEXT,
                    status TEXT NOT NULL,
                    source TEXT NOT NULL,
                    source_id INTEGER,
                    chat_id TEXT,
                    message_id INTEGER,
                    hashtag_index INTEGER NOT NULL DEFAULT 0,
                    api_error TEXT,
                    api_response TEXT,
                    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    applied_at DATETIME,
                    UNIQUE(source, source_id),
                    UNIQUE(chat_id, message_id, hashtag_index)
                )
                '''
            )
            conn.execute(
                '''CREATE INDEX IF NOT EXISTS idx_hashtag_events_payroll
                   ON hashtag_events(hashtag, status, event_date, telegram)'''
            )
    finally:
        conn.close()


def initialize_hashtag_events():
    """Создаёт единое хранилище начислений и переносит в него старые записи."""
    ensure_hashtag_events_table()
    conn = sqlite3.connect('db/omgbot.sql')
    try:
        with conn:
            conn.execute(
                '''
                INSERT OR IGNORE INTO hashtag_events (
                    telegram, hashtag, value, value_unit, comment, event_date,
                    status, source, source_id, applied_at
                )
                SELECT who, '#двойная', amount, 'hours', COALESCE(desc, ''),
                       date(d_rep), 'applied', 'legacy_double', ID, datetime('now')
                FROM double
                '''
            )
            conn.execute(
                '''
                INSERT OR IGNORE INTO hashtag_events (
                    telegram, hashtag, value, value_unit, event_date,
                    status, source, source_id, applied_at
                )
                SELECT who, '#автосим', amount, 'rubles', date(d_rep),
                       'applied', 'legacy_autosim', ID, datetime('now')
                FROM autosim
                '''
            )
            conn.execute(
                '''
                INSERT OR IGNORE INTO hashtag_events (
                    telegram, hashtag, value, value_unit, event_date,
                    status, source, source_id, applied_at
                )
                SELECT who, '#активация', amount, 'rubles', date(d_rep),
                       'applied', 'legacy_activation', ID, datetime('now')
                FROM activation
                '''
            )
            conn.execute(
                '''
                INSERT OR IGNORE INTO hashtag_events (
                    telegram, hashtag, value, value_unit, comment, event_date,
                    club, status, source, source_id, applied_at
                )
                SELECT who, '#др', ?, 'rubles', COALESCE(desc, ''), date(dt_rep),
                       club,
                       CASE status
                           WHEN 'Одобрено' THEN 'applied'
                           WHEN 'Отклонено' THEN 'rejected'
                           ELSE 'pending'
                       END,
                       'legacy_birthday', ID,
                       CASE WHEN status = 'Одобрено' THEN datetime('now') END
                FROM birthday
                ''',
                (LEGACY_BIRTHDAY_AMOUNT,),
            )
    finally:
        conn.close()


def _message_identity(message):
    chat = getattr(message, 'chat', None)
    chat_id = getattr(chat, 'id', None)
    message_id = getattr(message, 'message_id', None)
    if message_id is None:
        message_id = getattr(message, 'id', None)
    return (
        str(chat_id) if chat_id is not None else None,
        message_id,
    )


def _extract_remote_value(text_args):
    match = NUMBER_RE.match(text_args)
    if not match:
        return "", text_args.strip()
    value_text = match.group(1).replace(',', '.')
    return value_text, text_args[match.end():].strip()


def get_remote_hashtag_rules():
    """Возвращает правила OMG Shift с коротким кешем для справки и метаданных."""
    global _hashtag_rules_cache, _hashtag_rules_cache_until
    if hashtags_local_only():
        return [dict(rule) for rule in LOCAL_HASHTAG_RULES]
    now = time.monotonic()
    if now < _hashtag_rules_cache_until:
        return list(_hashtag_rules_cache.values())

    headers = {"Authorization": f"Bearer {SHIFTON_API_TOKEN}"}
    response = requests.get(
        f"{SHIFTON_API_URL}/api/bot/hashtags",
        headers=headers,
        timeout=5,
    )
    response.raise_for_status()
    payload = response.json()
    if not isinstance(payload, dict) or not payload.get("ok"):
        return []
    _hashtag_rules_cache = {
        str(rule.get("hashtag", "")).lower(): rule
        for rule in payload.get("hashtags", [])
        if rule.get("hashtag")
    }
    _hashtag_rules_cache_until = now + HASHTAG_RULES_CACHE_SECONDS
    return list(_hashtag_rules_cache.values())


def _get_hashtag_rule(hashtag):
    """Получает метаданные правила; окончательное решение всё равно принимает POST."""
    return next(
        (
            rule for rule in get_remote_hashtag_rules()
            if str(rule.get("hashtag", "")).lower() == hashtag
        ),
        None,
    )


def _save_pending_hashtag(
    message,
    hashtag,
    value,
    value_unit,
    comment,
    event_date,
    hashtag_index=0,
    source='omg_shift',
):
    ensure_hashtag_events_table()
    chat_id, message_id = _message_identity(message)
    conn = sqlite3.connect('db/omgbot.sql')
    try:
        with conn:
            existing = None
            if chat_id is not None and message_id is not None:
                existing = conn.execute(
                    '''SELECT id, status FROM hashtag_events
                       WHERE chat_id=? AND message_id=? AND hashtag_index=?''',
                    (chat_id, message_id, hashtag_index),
                ).fetchone()
            if existing:
                return existing[0], existing[1], False
            cursor = conn.execute(
                '''
                INSERT INTO hashtag_events (
                    telegram, hashtag, value, value_unit, comment, event_date,
                    status, source, chat_id, message_id, hashtag_index
                ) VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?)
                ''',
                (
                    f"@{message.from_user.username}",
                    hashtag,
                    value,
                    value_unit,
                    comment,
                    event_date,
                    source,
                    chat_id,
                    message_id,
                    hashtag_index,
                ),
            )
            return cursor.lastrowid, 'pending', True
    finally:
        conn.close()


def _finish_hashtag_event(event_id, status, response, error=None):
    conn = sqlite3.connect('db/omgbot.sql')
    try:
        with conn:
            conn.execute(
                '''
                UPDATE hashtag_events
                SET status=?, api_error=?, api_response=?,
                    applied_at=CASE WHEN ?='applied' THEN datetime('now') ELSE applied_at END
                WHERE id=?
                ''',
                (
                    status,
                    error,
                    json.dumps(response, ensure_ascii=False),
                    status,
                    event_id,
                ),
            )
    finally:
        conn.close()


def _post_remote_hashtag(hashtag, username, value_text, comment, event_date):
    headers = {
        "Authorization": f"Bearer {SHIFTON_API_TOKEN}",
        "Content-Type": "application/json",
    }
    payload = {
        "telegram": f"@{username}",
        "hashtag": hashtag,
        "value": value_text,
        "comment": comment,
        "date": event_date,
    }
    try:
        response = requests.post(
            f"{SHIFTON_API_URL}/api/bot/hashtag",
            json=payload,
            headers=headers,
            timeout=5,
        )
        result = response.json()
    except Exception as error:
        return (
            KPI_ERROR,
            "Не удалось передать хештег в OMG Shift. Попробуйте позже.",
            {"error": str(error)},
            "request_failed",
        )

    if not isinstance(result, dict):
        return (
            KPI_ERROR,
            "OMG Shift вернул некорректный ответ.",
            {"error": "invalid_response"},
            "invalid_response",
        )
    if result.get("ok"):
        return KPI_REMOTE_SUCCESS, "", result, None

    error = result.get("error", "unknown_error")
    if error == "hashtag_not_configured":
        return KPI_IGNORED, "", result, error
    messages = {
        "employee_not_found": f"Сотрудник с тегом @{username} не найден в OMG Shift.",
        "shift_not_found": f"На сегодня не найдена смена для @{username}.",
        "multiple_shifts_found": f"У @{username} найдено несколько смен за день, нужна ручная проверка.",
        "value_required": f"После {hashtag} необходимо указать положительное число.",
    }
    return (
        KPI_ERROR,
        messages.get(error, f"OMG Shift не обработал {hashtag}: {error}."),
        result,
        error,
    )


def do_remote_hashtag(hashtag, message, text_args, hashtag_index=0):
    """Передаёт начисление в OMG Shift и сохраняет подтверждённый результат."""
    if hashtags_local_only():
        return do_local_payroll_hashtag(hashtag, message, text_args, hashtag_index)
    username = getattr(message.from_user, 'username', None)
    if not username:
        return KPI_ERROR, "Не вижу Telegram username отправителя.", ""

    value_text, comment = _extract_remote_value(text_args)
    rule = None
    try:
        rule = _get_hashtag_rule(hashtag)
    except Exception as error:
        print(f"Не удалось получить правило {hashtag}: {error}")

    stored_value = float(value_text) if value_text else None
    value_unit = rule.get("valueUnit") if rule else None
    if rule and rule.get("type") == "fixed_bonus":
        stored_value = rule.get("amount")

    today = datetime.now(pytz.timezone('Europe/Moscow')).strftime('%Y-%m-%d')
    event_id, previous_status, created = _save_pending_hashtag(
        message,
        hashtag,
        stored_value,
        value_unit,
        comment,
        today,
        hashtag_index,
    )
    if not created:
        if previous_status == 'applied':
            return KPI_REMOTE_SUCCESS, "", ""
        if previous_status == 'ignored':
            return KPI_IGNORED, "", ""
        return KPI_ERROR, "Это сообщение уже обрабатывалось, но начисление не было подтверждено.", ""

    status, message_text, result, error = _post_remote_hashtag(
        hashtag, username, value_text, comment, today,
    )
    if status == KPI_REMOTE_SUCCESS:
        _finish_hashtag_event(event_id, 'applied', result)
        return KPI_REMOTE_SUCCESS, "", ""
    stored_status = 'ignored' if status == KPI_IGNORED else 'failed'
    _finish_hashtag_event(event_id, stored_status, result, error)
    if status == KPI_IGNORED:
        return KPI_IGNORED, "", ""
    return KPI_ERROR, message_text, ""


def do_local_payroll_hashtag(hashtag, message, text_args, hashtag_index=0):
    rule = next((rule for rule in LOCAL_HASHTAG_RULES if rule['hashtag'] == hashtag), None)
    if not rule:
        return KPI_IGNORED, '', ''
    if not getattr(message.from_user, 'username', None):
        return KPI_ERROR, 'Не вижу Telegram username отправителя.', ''
    validation_error = _validate_local_payroll_entry(hashtag, text_args)
    if validation_error:
        return validation_error
    if rule['type'] == 'fixed_bonus':
        value, comment = rule['amount'], text_args.strip()
    else:
        value_text, comment = _extract_remote_value(text_args)
        value = float(value_text) if value_text else 0
    today = datetime.now(pytz.timezone('Europe/Moscow')).strftime('%Y-%m-%d')
    event_id, status, created = _save_pending_hashtag(
        message, hashtag, value, rule['valueUnit'], comment, today, hashtag_index,
        source='local_hashtag',
    )
    if created:
        _finish_hashtag_event(event_id, 'applied', {'local_only': True})
    elif status != 'applied':
        return KPI_ERROR, 'Это сообщение уже обрабатывалось, но начисление не было подтверждено.', ''
    return KPI_SUCCESS, random.choice(TEXTS['aff']), ''

# ==========================================
# 3. МОДУЛЬНЫЕ ОБРАБОТЧИКИ ХЕШТЕГОВ
# ==========================================

def do_club_action(hashtag, message, text_args):
    """Обработчик для #продление и #инициатива (автоматически тянет клуб)."""
    if "факт" in text_args.lower():
        return KPI_INVALID, 'Даже у меня есть имя, значит и у него есть!',  "```Правильно!\nНикаких 'фактов'!```"
    if len(text_args) > 1024:
        return KPI_INVALID, "Слишком длинно!", "```Правильно!\nПожалуйста, меньше 1024 символов```"

    user_name = "@" + message.from_user.username
    today = datetime.now(pytz.timezone('Europe/Moscow')).strftime('%Y-%m-%d %H:%M:%S')

    # Ищем пользователя на смене
    club = get_user_club_today(message.from_user.username)
    shift_not_found = (club is None)
    if shift_not_found:
        club = "Неизвестно"

    # Запись в локальную базу
    table = action[hashtag]
    Insert(table, today, user_name, club, text_args)

    # Формируем красивый ответ
    if shift_not_found and not hashtags_local_only():
        return KPI_SAVED_ERROR, "Запись сохранена локально, но смена сотрудника на сегодня не найдена в OMG Shift.", ""
    return KPI_SUCCESS, random.choice(TEXTS['aff']) + f" (Клуб: {club})", ""


def do_bonus(hashtag, message, text_args):
    """Обработчик для #серт и #абик"""
    parts = text_args.split()
    if (
        len(parts) != 2
        or not parts[0].isnumeric()
        or not re.fullmatch(r'[0-9]+(?:[,.][0-9]+)?', parts[1])
    ):
        return KPI_INVALID, "Неверно написан хештег! Формат:", f"```Правильно!\n{hashtag} *номер* *сумма*```"
        
    num = parts[0]
    sale = float(parts[1].replace(',', '.'))
    if sale <= 0:
        return KPI_INVALID, "Сумма должна быть больше нуля!", f"```Правильно!\n{hashtag} *номер* *сумма*```"
    if sale.is_integer():
        sale = int(sale)

    table = bonus[hashtag]
    today = datetime.now(pytz.timezone('Europe/Moscow')).strftime('%Y-%m-%d')
    who = "@" + message.from_user.username
    Insert_bonus(table, num, today, who, sale)
    return KPI_SUCCESS, random.choice(TEXTS['aff']), ""


def do_review(message, text_args):
    """Обработчик для #отзывы"""
    parts = text_args.split(maxsplit=1)
    if not parts or not parts[0].isnumeric():
        return KPI_INVALID, "Неверно написан хештег! Формат:", "```Правильно!\n#отзывы *количество* *описание*```"
        
    amount = int(parts[0])
    desc = parts[1].strip() if len(parts) > 1 else ""
    today = datetime.now(pytz.timezone('Europe/Moscow')).strftime('%Y-%m-%d')
    who = "@" + message.from_user.username

    conn = sqlite3.connect('db/omgbot.sql')
    cur = conn.cursor()
    cur.execute("INSERT INTO reviews (who, d_rep, amount, desc) VALUES (?, ?, ?, ?)", (who, today, amount, desc))
    conn.commit()
    cur.close()
    conn.close()
    
    return KPI_SUCCESS, random.choice(TEXTS['aff']), ""


def do_penalty(message, text_args, bypass_admin=False):
    """Обработчик для #штраф"""
    # Поддержка старого вызова с OPENCLOSE
    if isinstance(text_args, list):
        if len(text_args) > 0 and text_args[0] == 'OPENCLOSE':
            bypass_admin = True
            text_args = " ".join(text_args[1:])

    parts = text_args.split(maxsplit=1)
    if len(parts) < 2:
        return KPI_INVALID, 'Формат неверный!', "```Правильно!\n#штраф @логин причина```"
        
    target_login = parts[0]
    desc = parts[1]
    
    initialize_kpi_calculation_schema()
    conn = sqlite3.connect('db/omgbot.sql')
    cur = conn.cursor()
    cur.execute("SELECT login FROM users WHERE login=?", (target_login,))
    if not cur.fetchone():
        conn.close()
        return KPI_INVALID, 'Нет такого логина в базе!', "```Правильно!\n#штраф @логин причина```"
    
    if role_of(message) == ROLE_OWNER or bypass_admin:
        today = datetime.now(pytz.timezone('Europe/Moscow')).strftime('%Y-%m-%d')
        cur.execute("INSERT INTO penalty (dt, name, desc) VALUES (?, ?, ?)", (today, target_login, desc))
        mirror_legacy_penalty(
            conn,
            cur.lastrowid,
            target_login,
            today,
            desc,
            f"@{message.from_user.username}",
        )
        conn.commit()
        conn.close()
        return KPI_SUCCESS, random.choice(TEXTS['penalty_phrases']), ""
    else:
        conn.close()
        return KPI_INVALID, 'Ещё чего выдумал!', "```Правильно!\nШтраф выписывает только руководство```"

# ==========================================
# 4. РОУТЕР ХЕШТЕГОВ (Главная точка входа)
# ==========================================

kpi_dict = {
    '#серт': lambda m, args: do_bonus('#серт', m, args),
    '#абик': lambda m, args: do_bonus('#абик', m, args),
    '#штраф': lambda m, args: do_penalty(m, args),
    '#продление': lambda m, args: do_club_action('#продление', m, args),
    '#инициатива': lambda m, args: do_club_action('#инициатива', m, args),
    '#отзывы': do_review,
}


def _combine_hashtag_results(local_result, remote_result):
    local_status, local_text, local_desc = local_result
    remote_status, remote_text, remote_desc = remote_result

    if remote_status in (KPI_REMOTE_SUCCESS, KPI_IGNORED):
        return local_result

    if local_status in (KPI_SUCCESS, KPI_SAVED_ERROR):
        details = "\n".join(
            part
            for part in (
                local_text if local_status == KPI_SAVED_ERROR else "",
                remote_text,
                remote_desc,
            )
            if part
        )
        return (
            KPI_SAVED_ERROR,
            details or "Локальная запись сохранена, но OMG Shift не подтвердил хештег.",
            "",
        )

    return local_result


def _parse_hashtag_entries(text):
    entries = []
    for raw_line in str(text or '').splitlines():
        line = raw_line.strip()
        if not line:
            continue
        match = HASHTAG_LINE_RE.match(line)
        if match:
            entries.append({
                'hashtag': match.group(1).lower(),
                'args': [str(match.group(2) or '').strip()],
            })
            continue
        if not entries:
            raise ValueError('Сообщение должно начинаться с хештега.')
        entries[-1]['args'].append(line)

    if not entries:
        raise ValueError('Текст пустой!')
    if len(entries) > MAX_HASHTAGS_PER_MESSAGE:
        raise ValueError(
            f'В одном сообщении можно указать не больше {MAX_HASHTAGS_PER_MESSAGE} хештегов.'
        )
    return [
        (entry['hashtag'], '\n'.join(part for part in entry['args'] if part).strip())
        for entry in entries
    ]


def _validate_local_payroll_entry(hashtag, text_args):
    if hashtag not in ('#двойная', '#автосим', '#активация'):
        return None
    value_text, _comment = _extract_remote_value(text_args)
    value = float(value_text) if value_text else 0
    if not math.isfinite(value) or value <= 0:
        return KPI_INVALID, f'После {hashtag} необходимо указать положительное число.', ''
    return None


def _validate_local_batch_entry(hashtag, text_args):
    if hashtag in bonus:
        parts = text_args.split()
        if (
            len(parts) != 2
            or not parts[0].isnumeric()
            or not re.fullmatch(r'[0-9]+(?:[,.][0-9]+)?', parts[1])
        ):
            return KPI_INVALID, 'Неверно написан хештег! Формат:', f'```Правильно!\n{hashtag} *номер* *сумма*```'
        if float(parts[1].replace(',', '.')) <= 0:
            return KPI_INVALID, 'Сумма должна быть больше нуля!', f'```Правильно!\n{hashtag} *номер* *сумма*```'
    elif hashtag == '#отзывы':
        parts = text_args.split(maxsplit=1)
        if not parts or not parts[0].isnumeric():
            return KPI_INVALID, 'Неверно написан хештег! Формат:', '```Правильно!\n#отзывы *количество* *описание*```'
    elif hashtag in action:
        if 'факт' in text_args.lower():
            return KPI_INVALID, 'Даже у меня есть имя, значит и у него есть!', "```Правильно!\nНикаких 'фактов'!```"
        if len(text_args) > 1024:
            return KPI_INVALID, 'Слишком длинно!', '```Правильно!\nПожалуйста, меньше 1024 символов```'
    elif hashtags_local_only():
        return _validate_local_payroll_entry(hashtag, text_args)
    return None


def _existing_hashtag_status(message, hashtag_index):
    chat_id, message_id = _message_identity(message)
    if chat_id is None or message_id is None:
        return None
    ensure_hashtag_events_table()
    conn = sqlite3.connect('db/omgbot.sql')
    try:
        row = conn.execute(
            '''SELECT status FROM hashtag_events
               WHERE chat_id=? AND message_id=? AND hashtag_index=?''',
            (chat_id, message_id, hashtag_index),
        ).fetchone()
        return row[0] if row else None
    finally:
        conn.close()


def _save_local_custom_goal_event(
    message, goal, value, comment, event_date, hashtag_index,
):
    ensure_hashtag_events_table()
    chat_id, message_id = _message_identity(message)
    conn = sqlite3.connect('db/omgbot.sql')
    try:
        with conn:
            existing = None
            if chat_id is not None and message_id is not None:
                existing = conn.execute(
                    '''SELECT id, status FROM hashtag_events
                       WHERE chat_id=? AND message_id=? AND hashtag_index=?''',
                    (chat_id, message_id, hashtag_index),
                ).fetchone()
            if existing:
                return existing[0], False
            cursor = conn.execute(
                '''
                INSERT INTO hashtag_events (
                    telegram, hashtag, value, value_unit, comment, event_date,
                    status, source, chat_id, message_id, hashtag_index,
                    applied_at
                ) VALUES (?, ?, ?, ?, ?, ?, 'applied', 'local_kpi_goal',
                          ?, ?, ?, datetime('now'))
                ''',
                (
                    f"@{message.from_user.username}", goal['hashtag'], value,
                    goal['unit_label'], comment, event_date, chat_id,
                    message_id, hashtag_index,
                ),
            )
            return cursor.lastrowid, True
    finally:
        conn.close()


def _record_custom_goal_remote_result(event_id, result, error=None):
    conn = sqlite3.connect('db/omgbot.sql')
    try:
        with conn:
            conn.execute(
                '''UPDATE hashtag_events
                   SET api_error=?, api_response=? WHERE id=?''',
                (error, json.dumps(result, ensure_ascii=False), event_id),
            )
    finally:
        conn.close()


def do_local_custom_goal_hashtag(
    goal, message, text_args, hashtag_index=0,
):
    username = getattr(message.from_user, 'username', None)
    if not username:
        return KPI_ERROR, "Не вижу Telegram username отправителя.", ""
    value_text, comment = _extract_remote_value(text_args)
    if not value_text or not comment:
        return (
            KPI_INVALID,
            f"Формат: {goal['hashtag']} число комментарий",
            f"```Например\n{goal['hashtag']} 1 описание результата```",
        )
    value = float(value_text)
    if value <= 0 or (goal['integer_only'] and not value.is_integer()):
        requirement = "целое положительное" if goal['integer_only'] else "положительное"
        return KPI_INVALID, f"Укажите {requirement} число и комментарий.", ""

    today = datetime.now(pytz.timezone('Europe/Moscow')).strftime('%Y-%m-%d')
    event_id, created = _save_local_custom_goal_event(
        message, goal, value, comment, today, hashtag_index,
    )
    if not created:
        return KPI_SUCCESS, "", ""

    if hashtags_local_only():
        return KPI_SUCCESS, random.choice(TEXTS['aff']), ''

    try:
        remote_rule = _get_hashtag_rule(goal['hashtag'])
    except Exception as error:
        _record_custom_goal_remote_result(
            event_id, {"error": str(error)}, "rules_request_failed",
        )
        return (
            KPI_SAVED_ERROR,
            "KPI сохранён локально, но не удалось проверить отправку в OMG Shift.",
            "",
        )
    if not remote_rule:
        return KPI_SUCCESS, random.choice(TEXTS['aff']), ""

    status, message_text, result, error = _post_remote_hashtag(
        goal['hashtag'], username, value_text, comment, today,
    )
    _record_custom_goal_remote_result(event_id, result, error)
    if status in (KPI_REMOTE_SUCCESS, KPI_IGNORED):
        return KPI_SUCCESS, random.choice(TEXTS['aff']), ""
    return (
        KPI_SAVED_ERROR,
        f"KPI сохранён локально, но OMG Shift не принял запись. {message_text}",
        "",
    )


def _hash_handle_one(message, hashtag, text_args, hashtag_index=0):
    moscow_today = datetime.now(pytz.timezone('Europe/Moscow')).date()
    custom_goal = get_active_custom_goal_by_hashtag(
        hashtag, period_month=moscow_today,
    )
    if custom_goal:
        return do_local_custom_goal_hashtag(
            custom_goal, message, text_args, hashtag_index,
        )
    if hashtag in kpi_dict:
        if hashtag != '#штраф' and _existing_hashtag_status(message, hashtag_index):
            local_result = (KPI_SUCCESS, '', '')
        else:
            local_result = kpi_dict[hashtag](message, text_args)
        if local_result[0] == KPI_INVALID or hashtag == '#штраф':
            return local_result
        if hashtags_local_only():
            if local_result[0] == KPI_SUCCESS:
                today = moscow_today.isoformat()
                event_id, _status, created = _save_pending_hashtag(
                    message, hashtag, None, None, text_args, today, hashtag_index,
                    source='local_kpi',
                )
                if created:
                    _finish_hashtag_event(event_id, 'applied', {'local_only': True})
            return local_result
        if hashtag_index:
            remote_result = do_remote_hashtag(
                hashtag,
                message,
                text_args,
                hashtag_index=hashtag_index,
            )
        else:
            remote_result = do_remote_hashtag(hashtag, message, text_args)
        return _combine_hashtag_results(local_result, remote_result)
    if hashtag_index:
        return do_remote_hashtag(
            hashtag,
            message,
            text_args,
            hashtag_index=hashtag_index,
        )
    return do_remote_hashtag(hashtag, message, text_args)


def _combine_batch_results(entries, results):
    if len(results) == 1:
        return results[0]

    failures = []
    local_saved = False
    any_success = False
    all_ignored = True

    for (hashtag, _text_args), result in zip(entries, results):
        status, text, desc = result
        if status == KPI_INVALID:
            return result
        if status in (KPI_SUCCESS, KPI_SAVED_ERROR):
            local_saved = True
        if status in (KPI_SUCCESS, KPI_REMOTE_SUCCESS):
            any_success = True
        if status != KPI_IGNORED:
            all_ignored = False
        if status in (KPI_ERROR, KPI_SAVED_ERROR):
            details = '\n'.join(part for part in (text, desc) if part)
            failures.append(f'{hashtag}: {details}' if details else hashtag)

    if failures:
        status = KPI_SAVED_ERROR if local_saved else KPI_ERROR
        return status, '\n\n'.join(failures), ''
    if all_ignored:
        return KPI_IGNORED, '', ''
    if local_saved:
        return KPI_SUCCESS, '', ''
    if any_success:
        return KPI_REMOTE_SUCCESS, '', ''
    return KPI_IGNORED, '', ''


def hash_handle(message):
    try:
        entries = _parse_hashtag_entries(message.text)
        if len(entries) > 1 and any(hashtag == '#штраф' for hashtag, _args in entries):
            return KPI_INVALID, '#штраф нужно отправлять отдельным сообщением.', ''

        for hashtag, text_args in entries:
            validation_error = _validate_local_batch_entry(hashtag, text_args)
            if validation_error:
                return validation_error

        results = [
            _hash_handle_one(message, hashtag, text_args, hashtag_index=index)
            for index, (hashtag, text_args) in enumerate(entries)
        ]
        return _combine_batch_results(entries, results)
    except Exception as e:
        print(f"Ошибка в hash_handle: {e}")
        if isinstance(e, ValueError):
            return KPI_INVALID, str(e), ''
        return KPI_ERROR, "Не удалось обработать хештег. Попробуйте ещё раз или обратитесь к администратору.", ""


def _sheet_number(value, percent=False):
    raw = re.sub(r'\s+', '', str(value or '')).replace(',', '.').strip()
    is_percent = raw.endswith('%')
    raw = raw.rstrip('%')
    match = re.search(r'-?[0-9]+(?:\.[0-9]+)?', raw)
    if not match:
        return 0.0
    number = float(match.group(0))
    if percent or is_percent:
        return number / 100.0 if is_percent else number
    return number


def _sheet_truthy(value):
    return str(value or '').strip().lower() in ('true', 'истина', '1', 'да')


def _sheet_month(value):
    raw = str(value or '').strip()
    for date_format in ('%d.%m.%Y', '%Y-%m-%d', '%d.%m.%Y %H:%M:%S'):
        try:
            parsed = datetime.strptime(raw, date_format)
            return parsed.year, parsed.month
        except ValueError:
            continue
    try:
        parsed = datetime(1899, 12, 30) + timedelta(days=float(raw))
        return parsed.year, parsed.month
    except (TypeError, ValueError):
        return None


def _kpi_sheet_context(spreadsheet, unformatted=False):
    employees = spreadsheet.worksheet_by_title('Сотрудники').get_values(
        start='A1',
        end='B60',
        returnas='matrix',
    )
    nickname_to_login = {
        str(row[0]).strip(): str(row[1]).strip()
        for row in employees
        if (
            len(row) > 1
            and str(row[0]).strip() not in ('', '-')
            and str(row[1]).strip() not in ('', '-')
        )
    }
    main_value_options = {}
    if unformatted:
        main_value_options['value_render'] = (
            pygsheets.ValueRenderOption.UNFORMATTED_VALUE
        )
    main_worksheet = spreadsheet.worksheet_by_title('Главный')
    main_values = main_worksheet.get_values(
        start='A1',
        end='AA60',
        returnas='matrix',
        **main_value_options,
    )
    if unformatted:
        selected_month = main_worksheet.get_value('C1')
    elif main_values and len(main_values[0]) > 2:
        selected_month = main_values[0][2]
    else:
        selected_month = datetime.now(
            pytz.timezone('Europe/Moscow')
        ).strftime('%Y-%m-%d')
    return nickname_to_login, main_values, selected_month


def _legacy_nickname_logins():
    conn = sqlite3.connect('db/omgbot.sql')
    try:
        rows = conn.execute(
            '''
            SELECT nick_name, login
            FROM users
            WHERE nick_name IS NOT NULL AND trim(nick_name) <> ''
              AND login IS NOT NULL AND trim(login) <> ''
            '''
        ).fetchall()
    finally:
        conn.close()
    return {
        str(nickname).strip(): str(login).strip()
        for nickname, login in rows
    }


def import_legacy_kpi_sheet_controls(spreadsheet=None):
    """Импортирует доступные штрафы и текущие отметки трансляций идемпотентно."""
    initialize_kpi_calculation_schema()
    if spreadsheet is None:
        client = pygsheets.authorize(
            service_file='key/omgbot-430116-e9a4d9c69b7f.json'
        )
        spreadsheet = client.open('KPI OMG VR')

    nickname_to_login, main_values, selected_month = _kpi_sheet_context(spreadsheet)
    legacy_nickname_to_login = _legacy_nickname_logins()
    legacy_nickname_to_login.update(nickname_to_login)
    imported_penalties = 0
    unmatched = []

    for worksheet in spreadsheet.worksheets():
        title = worksheet.title
        if title == 'Штрафы':
            period_month = selected_month
        elif title.startswith('Штрафы '):
            period_month = title.split(' ', 1)[1]
        else:
            continue

        values = worksheet.get_values(
            start='A1',
            end='F60',
            returnas='matrix',
        )
        categories = values[0][1:6] if values else []
        for row_index, row in enumerate(values[2:], start=3):
            nickname = str(row[0]).strip() if row else ''
            if not nickname:
                # В архивных листах пустая строка после сотрудников содержит итоги.
                continue
            login = legacy_nickname_to_login.get(nickname)
            counts = row[1:6] if len(row) > 1 else []
            if not login and any(_sheet_number(value) > 0 for value in counts):
                unmatched.append({
                    'sheet': title,
                    'row': row_index,
                    'nickname': nickname,
                })
                continue
            if not login:
                continue

            for column_index, raw_count in enumerate(counts, start=2):
                count = max(0, int(_sheet_number(raw_count)))
                reason = (
                    str(categories[column_index - 2]).strip()
                    if len(categories) >= column_index - 1
                    else 'Импортированный штраф'
                )
                for sequence in range(1, count + 1):
                    source_key = (
                        f'legacy-sheet:{title}:{row_index}:{column_index}:{sequence}'
                    )
                    if import_sheet_penalty(
                        login,
                        period_month,
                        reason,
                        source_key,
                    ):
                        imported_penalties += 1

    imported_streams = 0
    for row in main_values[7:]:
        nickname = str(row[1]).strip() if len(row) > 1 else ''
        login = nickname_to_login.get(nickname)
        if not login or len(row) <= 18 or not _sheet_truthy(row[18]):
            continue
        set_monthly_stream(
            login,
            selected_month,
            True,
            'legacy_import',
            source='legacy_google_sheet',
            overwrite=False,
        )
        imported_streams += 1

    return {
        'penalties': imported_penalties,
        'streams_seen': imported_streams,
        'unmatched': unmatched,
    }


def _sheet_shadow_rows(main_values, nickname_to_login):
    rows = []
    for row in main_values[7:]:
        nickname = str(row[1]).strip() if len(row) > 1 else ''
        login = nickname_to_login.get(nickname)
        if not login:
            continue

        def cell(index):
            return row[index] if len(row) > index else 0

        rows.append({
            'login': login,
            'nickname': nickname,
            'shifts': _sheet_number(cell(2)),
            'weighted_shifts': _sheet_number(cell(3)),
            'reviews': _sheet_number(cell(4)),
            'reviews_pct': _sheet_number(cell(5), percent=True),
            'forms': _sheet_number(cell(6)),
            'forms_pct': _sheet_number(cell(7), percent=True),
            'extensions': _sheet_number(cell(8)),
            'extensions_pct': _sheet_number(cell(9), percent=True),
            'certificates': _sheet_number(cell(10)),
            'certificates_pct': _sheet_number(cell(11), percent=True),
            'subscriptions': _sheet_number(cell(12)),
            'subscriptions_pct': _sheet_number(cell(13), percent=True),
            'initiatives': _sheet_number(cell(16)),
            'initiatives_pct': _sheet_number(cell(17), percent=True),
            'penalties': _sheet_number(cell(19)),
            'total_pct': _sheet_number(cell(20), percent=True),
            'weighted_pct': _sheet_number(cell(21), percent=True),
            'rank': _sheet_number(cell(24)),
        })
    return rows


def compare_server_kpi_with_sheet(spreadsheet=None):
    """Сравнивает новый расчёт с Google Sheets, не меняя ответы пользователям."""
    if spreadsheet is None:
        client = pygsheets.authorize(
            service_file='key/omgbot-430116-e9a4d9c69b7f.json'
        )
        spreadsheet = client.open('KPI OMG VR')
    nickname_to_login, main_values, selected_month = _kpi_sheet_context(
        spreadsheet,
        unformatted=True,
    )
    server_rows = calculate_monthly_kpi(
        selected_month,
        employee_logins=nickname_to_login.values(),
        ensure_schema=False,
    )
    sheet_rows = _sheet_shadow_rows(main_values, nickname_to_login)
    selected_date = _sheet_month(selected_month)
    data_worksheet = spreadsheet.worksheet_by_title('data')
    data_values = data_worksheet.get_values(
        start='A2',
        end=f'D{data_worksheet.rows}',
        returnas='matrix',
    )
    selected_data_rows = [
        tuple(str(value).strip() for value in row[:4])
        for row in data_values
        if len(row) >= 4 and _sheet_month(row[0]) == selected_date
    ]
    data_counts = Counter(selected_data_rows)
    return {
        'period_month': str(selected_month),
        'employees': len(sheet_rows),
        'differences': compare_with_sheet(server_rows, sheet_rows),
        'sheet_health': {
            'data_rows': len(selected_data_rows),
            'data_unique_rows': len(data_counts),
            'data_duplicate_rows': sum(
                count - 1
                for count in data_counts.values()
                if count > 1
            ),
        },
    }


def run_kpi_shadow_cycle():
    try:
        client = pygsheets.authorize(
            service_file='key/omgbot-430116-e9a4d9c69b7f.json'
        )
        spreadsheet = client.open('KPI OMG VR')
        imported = import_legacy_kpi_sheet_controls(spreadsheet)
        comparison = compare_server_kpi_with_sheet(spreadsheet)
        differences = comparison['differences']
        print(
            'KPI shadow: '
            f"month={comparison['period_month']}, "
            f"employees={comparison['employees']}, "
            f'differences={len(differences)}, '
            f"imported_penalties={imported['penalties']}, "
            f"unmatched_penalties={len(imported['unmatched'])}"
        )
        for difference in differences[:20]:
            print(f'KPI shadow difference: {difference}')
        for unresolved in imported['unmatched'][:20]:
            print(f'KPI legacy penalty unresolved: {unresolved}')
        return {
            'import': imported,
            'comparison': comparison,
        }
    except Exception as error:
        print(f'KPI shadow failed: {error}')
        return None


# ==========================================
# 5. СИНХРОНИЗАЦИЯ
# ==========================================

def init():
    read_ank_table()
    read_shifts()

def update_kpi():
    read_ank_table()
