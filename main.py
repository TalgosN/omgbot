import telebot
import os
import random
from constants import *
from sheets import *
import sqlite3
import pytz
import schedule
import threading
from menu import hello
from datetime import datetime, timedelta
import time
from openclose import (
    close_club,
    initialize_club_status_dashboard_schema,
    refresh_club_status_dashboard,
    send_status_close,
    send_status_open,
)
import kpi
from kpi import init
import requests
from bot_routing import CommandAwareTeleBot, CommandCooldown
from sender import safe_send
from permissions import (
    ROLE_EMPLOYEE,
    ROLE_MANAGER,
    can_auto_bind_by_username,
    get_user,
    initialize_permissions_schema,
    require_role,
)
from kpi_calculator import (
    initialize_kpi_calculation_schema,
    initialize_shift_time_schema,
)
from repair_catalog import initialize_repair_schema

validate_config()
bot = CommandAwareTeleBot(TELEGRAM_API_KEY, num_threads=4)
start_command_cooldown = CommandCooldown(seconds=3)

############################# main constants

##### taskdesk



def all_active_tasks_schedule():

    list_title=[]
    conn=sqlite3.connect('db/omgbot.sql')
    cur = conn.cursor()
    cur.execute("SELECT title FROM tasks WHERE status=?", ("В работе",))
    titles = cur.fetchall()
    cur.close()
    conn.close()

    for i in range(len(titles)):

        list_title.append(f'{i+1}) {titles[i][0]}')

    text="\n".join(list_title)
    bot.send_message(CHATS['reports'], f'🔺 Невыполненные #задачи:\n\n{text}\n\n @OMGVR_Admin_Bot') #здесь в канал репорт CHATS['reports']





def check_dynamic_events(bot):
    """Эта функция запускается каждую минуту"""
    
    # 1. Читаем СВЕЖИЙ конфиг
    clubs = get_clubs()
    
    # 2. Получаем текущее время и день недели
    tz = pytz.timezone('Europe/Moscow')
    now = datetime.now(tz)
    current_time = now.strftime("%H:%M:00") # "10:00:00"
    weekday = now.weekday() # 0 = Понедельник, 6 = Воскресенье
    current_time_short = now.strftime("%H:%M")
    weekday_str = str(now.weekday())

    # --- ЛОГИКА РАССЫЛОК ---
    try:
        conn = sqlite3.connect('db/omgbot.sql')
        cur = conn.cursor()
        
        # Читаем из НОВОЙ таблицы
        cur.execute(
            """SELECT id, text, photo, time, freq_type, freq_days
               FROM broadcasts
               WHERE status = 1
                 AND COALESCE(kind, 'information') = 'information'"""
        )
        active_broadcasts = cur.fetchall()

        for b_id, b_text, b_photo, b_time, freq_type, freq_days in active_broadcasts:
            if b_time == current_time_short:
                should_send = False
                
                # Новая строгая проверка дней
                if freq_type == "once":
                    should_send = True
                elif freq_type == "daily":
                    should_send = True
                elif freq_type == "custom" and freq_days and (weekday_str in freq_days):
                    should_send = True
                    
                if should_send:
                    from sender import safe_send
                    sent = safe_send(
                        bot, CHATS['main_group'], b_text,
                        photo=b_photo, parse_mode='HTML',
                    )
                    
                    # Отключаем только если тип строго "once" (однократно)
                    if freq_type == "once" and sent:
                        cur.execute("UPDATE broadcasts SET status = 0 WHERE id = ?", (b_id,))
                        conn.commit()

        cur.close()
        conn.close()
    except Exception as e:
        print(f"Ошибка в рассылках: {e}")
    # -----------------------

    try:
        from shift_tasks import start_shift_tasks
        start_shift_tasks(bot, now=now)
    except Exception as e:
        print(f"Ошибка обработки задач смены: {e}")

    # 3. Проверяем каждый клуб
    for club_name, info in clubs.items():
        # Пропускаем виртуальные клубы (если есть такая логика)
        if not info.get('is_physical'):
            continue
            
        conf = info['schedule']

        if current_time == conf['auto_close_time']:
            close_club(club_name, bot)

        # --- ПРОВЕРКА НА ЗАКРЫТИЕ (status_close_time) ---
        if current_time == conf['status_close_time']:
            send_status_close(club_name, bot)

        # --- ПРОВЕРКА НА ОТКРЫТИЕ ---
        # Если будни (0-4)
        if 0 <= weekday <= 4:
            if current_time == conf['open']['weekdays']:
                send_status_open(club_name, bot)
        
        # Если выходные (5-6)
        else:
            if current_time == conf['open']['weekend']:
                send_status_open(club_name, bot)

def schedule_func(bot): # Не забудь передать bot!
    # --- БАЗОВЫЕ ЗАДАЧИ (Статические) ---
    # Эти задачи не зависят от clubs.json, их можно оставить жесткими
    schedule.every().day.at("10:00:00", 'Europe/Moscow').do(init)
    schedule.every().monday.at("08:50:00", 'Europe/Moscow').do(all_active_tasks_schedule)
    schedule.every().day.at("08:45:00", 'Europe/Moscow').do(today_sched)
    
    from finance import auto_weekly_report
    schedule.every().monday.at("08:47:00", 'Europe/Moscow').do(auto_weekly_report, bot)

  
    from consumables import auto_consumables_report
    schedule.every().monday.at("08:55:00", 'Europe/Moscow').do(auto_consumables_report, bot, CHATS['reports'])

    from taskboard import auto_close_review_tasks, send_shift_review_reminders
    auto_close_review_tasks(bot=bot)
    schedule.every().day.at("08:57:00", 'Europe/Moscow').do(auto_close_review_tasks, bot=bot)
    schedule.every().day.at("09:05:00", 'Europe/Moscow').do(send_shift_review_reminders, bot)

    from records import start_records_refresh
    schedule.every(5).minutes.do(
        start_records_refresh,
        bot=bot,
        main_chat_id=CHATS['main_group'],
    )

    from birthday_greetings import start_birthday_greetings_check
    schedule.every().day.at("10:15:00", 'Europe/Moscow').do(
        start_birthday_greetings_check,
        bot,
        CHATS['main_group'],
    )
    schedule.every(30).minutes.do(
        start_birthday_greetings_check,
        bot,
        CHATS['main_group'],
    )

    from backup import run_scheduled_backup
    schedule.every().day.at("03:00:00", 'Europe/Moscow').do(
        run_scheduled_backup,
        bot,
        CHATS['me'],
    )

    from bronix import (
        send_daily_notification,
        start_bronix_sync,
        start_live_sync_if_active,
    )
    start_bronix_sync(bot, mode='live')
    schedule.every().day.at("08:00:00", 'Europe/Moscow').do(
        start_bronix_sync,
        bot,
        'daily',
    )
    schedule.every(5).minutes.do(start_live_sync_if_active, bot)
    schedule.every().day.at("08:20:00", 'Europe/Moscow').do(
        start_bronix_sync,
        bot,
        'callcenter',
    )
    schedule.every().day.at("08:30:00", 'Europe/Moscow').do(
        send_daily_notification,
        bot,
    )

    from bronix import start_main_booking_notifications
    schedule.every().day.at("09:00:00", 'Europe/Moscow').do(
        start_main_booking_notifications, bot, 'quests',
    )
    schedule.every().day.at("09:15:00", 'Europe/Moscow').do(
        start_main_booking_notifications, bot, 'staffing',
    )

    from rasp import start_shifton_chat_sync, start_shifton_notifications_check
    start_shifton_chat_sync()
    schedule.every().day.at("04:30:00", 'Europe/Moscow').do(start_shifton_chat_sync)
    schedule.every(15).seconds.do(start_shifton_notifications_check, bot)

    from steamtracker.jobs import (
        start_license_sync,
        start_store_enrichment,
        start_weekly_promo,
    )
    start_license_sync()
    schedule.every(4).hours.do(start_license_sync)
    schedule.every().day.at("05:30:00", 'Europe/Moscow').do(start_store_enrichment)
    schedule.every(1).minutes.do(
        start_weekly_promo,
        bot,
    )
    # --- ДИНАМИЧЕСКИЕ ЗАДАЧИ (Из таблицы) ---
    # Запускаем проверку каждую минуту. 
    # Она внутри себя сама разберется, во сколько кого открывать.
    schedule.every(1).minutes.do(check_dynamic_events, bot)

    start_records_refresh(
        bot=bot,
        main_chat_id=CHATS['main_group'],
    )
    from year_review import start_year_review_refresh
    start_year_review_refresh()
    schedule.every().hour.do(start_year_review_refresh)
    start_birthday_greetings_check(bot, CHATS['main_group'])

    # Вечный цикл
    while True:
        try:
            schedule.run_pending()
        except Exception as e:
            print(f"Ошибка фонового задания: {e}")
        time.sleep(1)






# main
def create_tables():
    # Задачи
    conn=sqlite3.connect('db/omgbot.sql')
    cur = conn.cursor()
    cur.execute('CREATE TABLE IF  NOT EXISTS tasks (ID INTEGER PRIMARY KEY AUTOINCREMENT, dtrep date, type varchar(50), club varchar(50), title varchar(50), photo BLOB, desc varchar(1024),status varchar(10), dtfb date,feedback varchar(1024))')
    conn.commit()
    cur.close()
    # Открытия и закрытия
    cur = conn.cursor()
    cur.execute('CREATE TABLE IF  NOT EXISTS activity (ID INTEGER PRIMARY KEY AUTOINCREMENT, dtrep datetime, login varchar(50), club varchar(50), action varchar(50))')
    conn.commit()
    cur.close()
    # Новая таблица юзеров
    # Статусы: -1 - заблокирован, 0 - сотрудник, 1 - ремонтник, 2 - менеджер, 3 - руководство
    cur = conn.cursor()
    cur.execute('CREATE TABLE IF  NOT EXISTS users (ID INTEGER PRIMARY KEY AUTOINCREMENT,  login varchar(50), first_name varchar(50), second_name varchar(50), nick_name varchar(50), bday date, phone varchar(50), email varchar(50),status INTEGER, chatid varchar(50))')
    conn.commit()
    cur.close()
    #таблица нала
    cur = conn.cursor()
    cur.execute('CREATE TABLE IF  NOT EXISTS nal (ID INTEGER PRIMARY KEY AUTOINCREMENT, drep date, club varchar(50), amount INTEGER)')
    conn.commit()
    cur.close()
    # штрафы

    cur = conn.cursor()
    cur.execute('CREATE TABLE IF NOT EXISTS penalty (ID INTEGER PRIMARY KEY, dt DATE, name varchar(50), desc varchar(50))')
    conn.commit()
    cur.close()

    # Почасовые ставки с историей изменений и переопределением для отдельных клубов
    cur = conn.cursor()
    cur.execute('''
        CREATE TABLE IF NOT EXISTS payroll_rates (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            login TEXT NOT NULL,
            club TEXT NOT NULL DEFAULT '*',
            hourly_rate REAL NOT NULL CHECK (hourly_rate >= 0),
            valid_from DATE NOT NULL,
            valid_to DATE,
            source TEXT NOT NULL DEFAULT 'manual',
            UNIQUE(login, club, valid_from)
        )
    ''')
    cur.execute('CREATE INDEX IF NOT EXISTS idx_payroll_rates_login_dates ON payroll_rates(login, valid_from, valid_to)')
    conn.commit()
    cur.close()
    
    cur = conn.cursor()
    cur.execute('''
        CREATE TABLE IF NOT EXISTS consumables (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            club TEXT,
            name TEXT NOT NULL,
            quantity INTEGER DEFAULT 0,
            min_limit INTEGER DEFAULT 5
        )
    ''')
    conn.commit()
    cur.close()

    cur = conn.cursor()
    cur.execute('''
        CREATE TABLE IF NOT EXISTS consumables_history (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            item_id INTEGER,
            club TEXT,
            name TEXT,
            user_name TEXT,
            old_qty INTEGER,
            new_qty INTEGER,
            updated_at TIMESTAMP
        )
    ''')
    conn.commit()
    cur.close()

    cur = conn.cursor()
    cur.execute('''
        CREATE TABLE IF NOT EXISTS broadcasts (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            text TEXT,
            photo TEXT,
            time TEXT,
            freq_type TEXT,
            freq_days TEXT,
            status INTEGER DEFAULT 1
        )
    ''')
    conn.commit()
    cur.close()

    conn.close()
    
    

def create_tables_KPI():
    conn=sqlite3.connect('db/omgbot.sql')
    cur = conn.cursor()
    conn.commit()
    cur.close()

    cur = conn.cursor()
    cur.execute('CREATE TABLE IF  NOT EXISTS afterparty (ID INTEGER PRIMARY KEY AUTOINCREMENT, dt_rep datetime, who varchar(50), club varchar(50), desc varchar(1024), status varchar(50))')
    conn.commit()
    cur.close()

    cur = conn.cursor()
    cur.execute('CREATE TABLE IF  NOT EXISTS birthday (ID INTEGER PRIMARY KEY AUTOINCREMENT, dt_rep datetime, who varchar(50), club varchar(50), desc varchar(1024), status varchar(50))')
    conn.commit()
    cur.close()

    cur = conn.cursor()
    cur.execute('CREATE TABLE IF  NOT EXISTS initiative (ID INTEGER PRIMARY KEY AUTOINCREMENT, dt_rep datetime, who varchar(50), club varchar(50), desc varchar(1024), status varchar(50))')
    conn.commit()
    cur.close()
    
    cur = conn.cursor()
    cur.execute('CREATE TABLE IF  NOT EXISTS sert (ID INTEGER PRIMARY KEY AUTOINCREMENT, num varchar (4),d_rep date, who varchar(50), bonus integer)')
    conn.commit()
    cur.close()
    
    cur = conn.cursor()
    cur.execute('CREATE TABLE IF  NOT EXISTS abik (ID INTEGER PRIMARY KEY AUTOINCREMENT, num varchar (3),d_rep date, who varchar(50), bonus integer)')
    conn.commit()
    cur.close()
    
    cur = conn.cursor()
    cur.execute('CREATE TABLE IF  NOT EXISTS reviews (ID INTEGER PRIMARY KEY AUTOINCREMENT,  who varchar(50), d_rep date, amount integer, desc varchar(50))')
    conn.commit()
    cur.close()

    cur = conn.cursor()
    cur.execute('CREATE TABLE IF NOT EXISTS autosim (ID INTEGER PRIMARY KEY AUTOINCREMENT, who varchar(50), d_rep date, amount REAL)')
    conn.commit()
    cur.close()

    cur = conn.cursor()
    cur.execute('CREATE TABLE IF NOT EXISTS activation (ID INTEGER PRIMARY KEY AUTOINCREMENT, who varchar(50), d_rep date, amount REAL)')
    conn.commit()
    cur.close()

    cur = conn.cursor()
    cur.execute('CREATE TABLE IF  NOT EXISTS double (ID INTEGER PRIMARY KEY AUTOINCREMENT,  who varchar(50), d_rep date, amount integer, desc varchar(50))')
    conn.commit()
    cur.close()

    conn.close()


user_last_message_time = {}

def is_spam(message):
    user_id = message.from_user.id
    current_time = time.time()

    if user_id in user_last_message_time:
        if current_time - user_last_message_time[user_id] < MESSAGE_LIMIT_TIME:
            # Молча игнорируем спам, чтобы не засорять чат ответами "не так часто"
            return False
            
    user_last_message_time[user_id] = current_time
    return True

def send_react(message,emoji):
    
    url = f'https://api.telegram.org/bot{TELEGRAM_API_KEY}/setMessageReaction'
    data = {
        'chat_id': message.chat.id,
        'message_id': message.id,
        'reaction': [
            {
                'type': 'emoji',
                
                'emoji': emoji # Вариант со списком из смайликов.
            }
        ],
        'is_big': False
    }
    try:
        response = requests.post(url, json=data, timeout=10)
        response.raise_for_status()
        result = response.json()
        if not result.get("ok"):
            raise RuntimeError(result.get("description", "неизвестная ошибка Telegram"))
        return True
    except (requests.RequestException, ValueError, RuntimeError) as e:
        print(f"Ошибка отправки реакции Telegram: {e}")
        return False
'''
Indexes of users
0 - id
1 - login
2 - name
3 - second name
4 - nick_name
5 - Birthday
6 - phone
7 - email
8 - status
9 - chatid
'''



############################# start
create_tables()
from rasp import initialize_shifton_employee_schema
initialize_shifton_employee_schema()
initialize_permissions_schema()
initialize_club_status_dashboard_schema()
create_tables_KPI()
initialize_kpi_calculation_schema()
initialize_shift_time_schema()
initialize_repair_schema()
from shift_tasks import initialize_shift_tasks_schema
initialize_shift_tasks_schema()
from birthday_greetings import initialize_birthday_schema
initialize_birthday_schema()
finalize_legacy_kpi_approval()
kpi.initialize_hashtag_events()



# Переделать чтобы кидало сразу в меню без старта


@bot.message_handler(commands=['start'])
def start(message):
    if message.chat.id <= 0:
        bot.send_message(message.chat.id, 'Откройте личный чат с ботом и отправьте /start там.')
        return
    if not start_command_cooldown.allow(message.from_user.id, 'start'):
        return
    bot.clear_step_handler_by_chat_id(message.chat.id)
    newly_bound = False

    try:
        user_status = bot.get_chat_member(CHATS['main_group'], message.from_user.id).status
        if user_status in ['left', 'kicked']:
            bot.send_message(message.chat.id, 'Сначала вступите в рабочую группу!')
            return
    except Exception as e:
        print(f"Ошибка проверки участника конфы: {e}")
        bot.send_message(message.chat.id, 'Внутренняя ошибка проверки прав доступа.')
        return

    if not message.from_user.username:
        bot.send_message(message.chat.id, 'Для регистрации установите публичный username в Telegram.')
        return

    login = f"@{message.from_user.username}"
    user = get_user(message)
    if not user:
        conn = sqlite3.connect('db/omgbot.sql')
        conn.row_factory = sqlite3.Row
        try:
            same_login = conn.execute(
                'SELECT * FROM users WHERE lower(login)=lower(?) ORDER BY ID LIMIT 1',
                (login,),
            ).fetchone()
            if same_login and same_login['chatid'] not in (None, ''):
                bot.send_message(message.chat.id, 'Этот Telegram username уже привязан к другой учётной записи. Обратитесь к руководству.')
                return
            if same_login and not can_auto_bind_by_username(same_login):
                bot.send_message(
                    message.chat.id,
                    'Учётные записи менеджеров и руководителей нельзя привязать автоматически. '
                    'Обратитесь к действующему руководителю для ручной привязки Telegram ID.',
                )
                return
            with conn:
                if same_login:
                    conn.execute(
                        'UPDATE users SET chatid=? WHERE ID=?',
                        (str(message.from_user.id), same_login['ID']),
                    )
                else:
                    conn.execute(
                        'INSERT INTO users (login, chatid) VALUES (?, ?)',
                        (login, str(message.from_user.id)),
                    )
            newly_bound = True
        finally:
            conn.close()
        user = get_user(message)

    if user['status'] == -1:
        bot.send_message(message.chat.id, 'Доступ запрещен!')
        return

    if user['status'] is None:
        from auth import start_auth
        start_auth(message, bot)
        return

    if newly_bound:
        from rasp import register_shifton_chat
        registration = register_shifton_chat(login, message.from_user.id)
        if not registration.get("ok"):
            print(f"Ошибка регистрации чата OMG Shift для {login}: {registration.get('error', 'unknown_error')}")
        else:
            try:
                from account import apply_omg_identity, sync_google_dependencies
                identity = apply_omg_identity(message.from_user.id, login, registration.get("employee"))
                if identity["changed"]:
                    sync_google_dependencies(full=True)
            except ValueError as e:
                print(f"Ошибка синхронизации профиля OMG Shift: {e}")
    hello(message.from_user.id, bot)


def _restore_private_navigation(message):
    if message.chat.id > 0:
        hello(message.chat.id, bot)


@bot.message_handler(commands=['weather'])
def weather(message):
    if require_role(message, bot, ROLE_EMPLOYEE):
        try: 
            from weather import get_weather
            text = get_weather()
            bot.send_message(message.chat.id,text)
        except Exception:
            bot.send_message(message.chat.id,"Прости, не знаю!")
        _restore_private_navigation(message)

@bot.message_handler(commands=['today'])
def cmd_today_schedule(message):
    """Ручной вызов расписания на сегодня"""
    if require_role(message, bot, ROLE_EMPLOYEE):
        try: 
            # Получаем текущую дату по Москве в нужном формате
            today_date = datetime.now(pytz.timezone('Europe/Moscow')).strftime("%Y-%m-%d")
            from rasp import get_today_schedule
            
            line = '#сегодня\n'
            # Вызываем обновленную функцию из rasp.py
            text = line + get_today_schedule(today_date)
            
            # Отправляем в тот чат, откуда вызвали команду
            bot.send_message(message.chat.id, text)
        except Exception as e:
            bot.send_message(message.chat.id, f"Произошла ошибка при получении расписания: {e}")
        _restore_private_navigation(message)


@bot.message_handler(commands=['bronix_test'])
def command_bronix_test(message):
    if require_role(message, bot, ROLE_MANAGER):
        from bronix import send_test_notification
        send_test_notification(message, bot)

@bot.message_handler(commands=['repair'])
def repair_list(message):
    if require_role(message, bot, ROLE_EMPLOYEE):
        conn = sqlite3.connect('db/omgbot.sql')
        cur = conn.cursor()
        # Получаем задачи с указанием клуба
        cur.execute("SELECT id, title, club FROM tasks WHERE status='В работе' AND type='Ремонт'")
        tasks = cur.fetchall()
        cur.close()
        conn.close()  
            # Создаем словарь для группировки задач по клубам
        club_names = get_clublist_task()
        tasks_by_club = {club: [] for club in club_names}
        for task_id, title, club in tasks:
            if club in tasks_by_club:
                tasks_by_club[club].append((task_id, title))

        text_lines = []
        task_counter = 1  # Общий счетчик задач

        # Формируем текст с группировкой по клубам
        for club in club_names:
            club_tasks = tasks_by_club[club]
            if club_tasks:  # Если есть задачи для этого клуба
                text_lines.append(f"\n<b>{club}:</b>")
                for task_id, title in club_tasks:
                    text_lines.append(f"{task_counter}) {title}")
                    task_counter += 1

        text = "\n".join(text_lines) if text_lines else "Нет активных задач по ремонту"

        bot.send_message(message.chat.id, f'Вот список текущих ремонтов:\n{text}', parse_mode='HTML')
        _restore_private_navigation(message)


def _run_private_menu_command(message, callback):
    if message.chat.id <= 0:
        bot.send_message(message.chat.id, 'Эта команда доступна в личном чате с ботом.')
        return
    if not require_role(message, bot, ROLE_EMPLOYEE):
        return
    bot.clear_step_handler_by_chat_id(message.chat.id)
    callback()


@bot.message_handler(commands=['menu'])
def command_menu(message):
    _run_private_menu_command(message, lambda: hello(message.chat.id, bot))


@bot.message_handler(commands=['shift'])
def command_shift(message):
    from openclose import func_today
    _run_private_menu_command(message, lambda: func_today(message, bot))


@bot.callback_query_handler(func=lambda call: str(call.data or '').startswith('shift_flow:'))
def shift_flow_callback(call):
    if not require_role(call, bot, ROLE_EMPLOYEE):
        return
    try:
        bot.answer_callback_query(call.id)
    except Exception:
        pass
    message = call.message
    message.from_user = call.from_user
    try:
        bot.edit_message_reply_markup(
            chat_id=message.chat.id,
            message_id=message.message_id,
            reply_markup=None,
        )
    except Exception:
        pass
    from openclose import check_club, func_today, warn_legacy_shift_flow
    if call.data == 'shift_flow:cancel':
        func_today(message, bot)
        return
    legacy_actions = {
        'shift_flow:open:legacy': '✅ Открыть смену',
        'shift_flow:close:legacy': '🚫 Закрыть смену',
    }
    legacy_action = legacy_actions.get(call.data)
    if legacy_action:
        warn_legacy_shift_flow(message, legacy_action, bot)
        return
    actions = {
        'shift_flow:open:legacy_confirmed': '✅ Открыть смену',
        'shift_flow:close:legacy_confirmed': '🚫 Закрыть смену',
    }
    action = actions.get(call.data)
    if not action:
        bot.send_message(message.chat.id, 'Не удалось определить способ открытия смены.')
        func_today(message, bot)
        return
    check_club(message, action, bot)


@bot.callback_query_handler(func=lambda call: str(call.data or '').startswith('nav:'))
def navigation_callback(call):
    if not require_role(call, bot, ROLE_EMPLOYEE):
        return
    try:
        bot.answer_callback_query(call.id)
    except Exception:
        pass
    bot.clear_step_handler_by_chat_id(call.message.chat.id)
    try:
        bot.delete_message(call.message.chat.id, call.message.message_id)
    except Exception:
        try:
            bot.edit_message_reply_markup(
                call.message.chat.id,
                call.message.message_id,
                reply_markup=None,
            )
        except Exception:
            pass
    call.message.from_user = call.from_user
    if call.data == 'nav:help':
        from menu import help as show_help
        show_help(bot, call.message)
    elif call.data == 'nav:admin':
        if require_role(call, bot, ROLE_MANAGER):
            from menu import admin_menu
            admin_menu(call.message, bot)
        else:
            hello(call.message.chat.id, bot)
    else:
        hello(call.message.chat.id, bot)


@bot.message_handler(commands=['schedule'])
def command_schedule(message):
    from rasp import rasp
    _run_private_menu_command(message, lambda: rasp(message, bot))


@bot.message_handler(commands=['problems'])
def command_problems(message):
    from menu import open_problems_app
    _run_private_menu_command(message, lambda: open_problems_app(message, bot))


@bot.message_handler(commands=['account'])
def command_account(message):
    from account import account_settings
    _run_private_menu_command(message, lambda: account_settings(message, bot))


@bot.message_handler(commands=['consumables'])
def command_consumables(message):
    def show_migration_notice():
        bot.send_message(
            message.chat.id,
            'Расходники перенесены в приложение OMG VR.',
        )
        open_kpi_app(message)

    _run_private_menu_command(message, show_migration_notice)


@bot.message_handler(commands=['steam'])
def command_steam(message):
    from steamtracker.admin import promotion_admin_menu
    _run_private_menu_command(message, lambda: promotion_admin_menu(message, bot))


@bot.message_handler(commands=['help'])
def command_help(message):
    from menu import help as show_help
    _run_private_menu_command(message, lambda: show_help(bot, message))


@bot.message_handler(func=lambda message: message.text in ['👨🏻‍💻 Смена', '🚩 Доска проблем', '🎮 Steam Tracker', '👤 Аккаунт', '🗓 Расписание', '💲 Финансы', '🧑🏻‍💻 Управление', '🧑🏻‍💻 Админ панель', '🆘 Помощь', '⚙️ Обновить настройки', OWNER_EMPLOYEE_MODE_BUTTON, OWNER_MODE_BUTTON])
def handle_main_menu(message):
    if require_role(message, bot, ROLE_EMPLOYEE):
        bot.clear_step_handler_by_chat_id(message.chat.id)
        from menu import func
        func(message, bot)
        
@bot.message_handler(func=lambda message: message.text is not None and '/' not in message.text and not message.text.startswith('#'))
def SaySmth(message): #fun talk
    if message.text.lower().find('кц офф')!=-1:
        send_react(message,"😴")

    elif message.text.lower().find('кц')!=-1 and message.text.lower().find('афк')!=-1:
        send_react(message,"👀")

    elif message.text.lower().find('кц')!=-1 and message.text.lower().find('с вами')!=-1:
        send_react(message,random.choice(emojis['confirm']))

    elif message.text.lower().find('виарыч')!=-1 and message.text.lower().find('как дела')!=-1:
        send_react(message, random.choice(emojis['mood']))
        bot.reply_to(message, random.choice(TEXTS['how_are_you']))
        

    elif message.text.lower().find('виарыч')!=-1 and message.text.lower().find('жги')!=-1:
        send_react(message,"🔥")
        bot.reply_to(message, random.choice(TEXTS['burn']))

    else:
        from menu import restore_main_menu_for_private_text
        restore_main_menu_for_private_text(message, bot)


        
@bot.message_handler(func=lambda message: message.text is not None and '/' not in message.text and message.text.startswith('#'))
def HashTags(message): #KPI handler
    if str(message.chat.id) != str(CHATS['main_group']):
        return
    if require_role(message, bot, ROLE_EMPLOYEE) and is_spam(message):
        try:
            from kpi import hash_handle
            status, text, desc = hash_handle(message)

            if status in (kpi.KPI_SUCCESS, kpi.KPI_REMOTE_SUCCESS):
                if status == kpi.KPI_SUCCESS:
                    from kpi import update_kpi
                    update_kpi()
                if not send_react(message, random.choice(emojis['confirm'])):
                    bot.reply_to(message, "Запись сохранена, но не удалось поставить реакцию.")
            elif status == kpi.KPI_IGNORED:
                return
            elif status == kpi.KPI_INVALID:
                if not send_react(message, '👎'):
                    bot.reply_to(message, "Не удалось поставить реакцию. Проверьте формат хештега.")
            else:
                if status == kpi.KPI_SAVED_ERROR:
                    from kpi import update_kpi
                    update_kpi()
                full_text = f"{text}\n{desc}".strip()
                bot.reply_to(message, full_text)

        except Exception as e:
            bot.send_message(CHATS['me'], str(e))
            bot.reply_to(message, "По-видимому, что-то пошло не так:(")
            


############################# leave and join


@bot.message_handler(content_types=["new_chat_members"])
def handler_new_member(message): # Приветсвие нового сотрудника и запись его логина в БД
    if str(message.chat.id) != str(CHATS['main_group']):
        return
    member = message.new_chat_members[0]
    if member.is_bot:
        return
    user_name = member.first_name
    
    bot.send_message(message.chat.id, "Добро пожаловать в нашу команду, {0}! В свободное время пройди регистрацию у меня (нужно написать мне /start в личные сообщения - НЕ СЮДА!)\n\nС помощью меня в будущем тебе нужно будет:\n- Открывать и закрывать смену\n- Писать обратную связь по клубам (через доску предложений)\n- Получать бонусы KPI (за продления, ДР, инициативы, продажу абонементов и сертификатов)\n\nВ обязательном порядке подпишись на наш инфоканал - https://t.me/+Q2YQbLpwLIswYWY6\n\nПо всем вопросам по моей работе обращайся к @talgos_n".format(user_name))
    
    conn=sqlite3.connect('db/omgbot.sql')
    cur = conn.cursor()
    cur.execute("SELECT * FROM users WHERE CAST(chatid AS TEXT)=CAST(? AS TEXT)", (member.id,))
    users = cur.fetchall()
    cur.close()
    
    if len(users)==0:
        if not member.username:
            conn.close()
            bot.send_message(message.chat.id, f'{user_name}, установи публичный username в Telegram перед регистрацией у бота.')
            return
        cur = conn.cursor()
        same_login = cur.execute(
            'SELECT 1 FROM users WHERE lower(login)=lower(?) LIMIT 1',
            (f'@{member.username}',),
        ).fetchone()
        if same_login:
            cur.close()
            conn.close()
            bot.send_message(message.chat.id, f'{user_name}, этот username уже связан с другой учётной записью. Обратись к руководству.')
            return
        cur.execute("INSERT INTO users (login, chatid) VALUES (?, ?)", ("@"+member.username, str(member.id)))
        conn.commit()
        cur.close()
    conn.close()

@bot.message_handler(content_types=['left_chat_member'])
def handler_left_member(message): # Прощание с сотрудником и изменение его статуса
    if str(message.chat.id) != str(CHATS['main_group']):
        return
    user_name = message.left_chat_member.first_name
    bot.send_message(message.chat.id, "Туда тебе и дорога, {0}!".format(user_name))
    conn=sqlite3.connect('db/omgbot.sql')
    cur = conn.cursor()
    previous = cur.execute(
        "SELECT login, status, chatid FROM users WHERE CAST(chatid AS TEXT)=CAST(? AS TEXT)",
        (message.left_chat_member.id,),
    ).fetchone()
    cur.execute("UPDATE users SET status=? WHERE CAST(chatid AS TEXT)=CAST(? AS TEXT)", (-1, message.left_chat_member.id))
    if previous and previous[1] != -1:
        cur.execute(
            '''INSERT INTO role_audit
               (changed_at, actor_chatid, actor_login, target_chatid,
                target_login, old_status, new_status)
               VALUES (datetime('now', '+3 hours'), ?, ?, ?, ?, ?, ?)''',
            ('system:main_group_leave', None, previous[2], previous[0], previous[1], -1),
        )
    conn.commit()
    cur.close()
    conn.close()

#############################


  


@bot.message_handler(commands=['roll'])
def roll(message):
    if not require_role(message, bot, ROLE_EMPLOYEE):
        return
    emoji = random.choice(emojis['roll'])
            
    send_react(message,emoji)
    _restore_private_navigation(message)


@bot.message_handler(commands=['kpi', 'app'])
def open_kpi_app(message):
    if not require_role(message, bot, ROLE_EMPLOYEE):
        return
    webapp_url = KPI_WEBAPP_URL
    runtime_url_path = os.path.join('data', 'kpi_webapp_url.txt')
    if not webapp_url and os.path.exists(runtime_url_path):
        with open(runtime_url_path, 'r', encoding='utf-8') as runtime_url_file:
            webapp_url = runtime_url_file.read().strip()
    if not webapp_url:
        bot.send_message(
            message.chat.id,
            'OMG VR Mini App ещё не подключён к HTTPS-ссылке.',
        )
        _restore_private_navigation(message)
        return
    markup = telebot.types.InlineKeyboardMarkup()
    markup.add(telebot.types.InlineKeyboardButton(
        '🟣 Открыть OMG VR',
        web_app=telebot.types.WebAppInfo(webapp_url),
    ))
    if message.chat.id > 0:
        from menu import add_navigation_buttons, hide_reply_keyboard
        add_navigation_buttons(markup)
        hide_reply_keyboard(message.chat.id, bot)
    bot.send_message(
        message.chat.id,
        'Внутреннее приложение OMG VR:',
        reply_markup=markup,
    )



def today_sched():
    """Автоматическая рассылка расписания в 08:45."""
    today = datetime.now(pytz.timezone('Europe/Moscow')).date()
    today_date = today.strftime('%Y-%m-%d')
    from bot_tips import append_daily_bot_tip
    from rasp import get_today_schedule
    
    line = '#сегодня\n'
    text = line + get_today_schedule(today_date)
    text = append_daily_bot_tip(text, today)
    bot.send_message(CHATS['main_group'], text)

    
########################################################################

############################# core taskboard

###### start
from taskboard import register_callback, register_callback2, register_readonly_callback
register_callback (bot)
register_callback2 (bot)
register_readonly_callback(bot)

from admin_panel import register_broadcast_callbacks
register_broadcast_callbacks(bot)

from shift_tasks import register_shift_task_admin_handlers
register_shift_task_admin_handlers(bot)

from consumables import register_consumables_callbacks
register_consumables_callbacks(bot)
from admin_panel import register_admin_consumables_callbacks
register_admin_consumables_callbacks(bot)

from steamtracker.telegram import register_steamtracker_handlers
register_steamtracker_handlers(bot)

from steamtracker.admin import register_promo_admin_callbacks
register_promo_admin_callbacks(bot)

if __name__ == "__main__":
    threading.Thread(target=schedule_func, args=(bot,), name="omgbot-scheduler", daemon=True).start()

    refresh_club_status_dashboard(bot)

    for task_name, startup_task in (("сотрудников", update_users), ("KPI", init)):
        try:
            startup_task()
        except Exception as e:
            print(f"Ошибка стартовой синхронизации {task_name}: {e}")

    conn=sqlite3.connect('db/omgbot.sql')
    cur = conn.cursor()
    cur.execute("SELECT chatid FROM users WHERE status <>-1")
    users=cur.fetchall()
    


    cur.close()
    conn.close()

    try:
        bot.infinity_polling(timeout=10, long_polling_timeout = 5)
    except Exception as e:
        print(e)
