import json
import sqlite3
import tempfile
import types
import unittest
from contextlib import closing
from datetime import datetime
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
from zoneinfo import ZoneInfo

import shift_tasks


class TaskCompletionGuardTest(unittest.TestCase):
    def test_only_same_task_is_blocked_and_guard_is_released(self):
        with shift_tasks._task_completion_guard('test-db', 1):
            with self.assertRaises(ValueError):
                with shift_tasks._task_completion_guard('test-db', 1):
                    self.fail('Duplicate task must not enter')
            with shift_tasks._task_completion_guard('test-db', 2):
                pass
        with shift_tasks._task_completion_guard('test-db', 1):
            pass

    def test_guard_is_released_after_failure(self):
        with self.assertRaises(RuntimeError):
            with shift_tasks._task_completion_guard('test-db', 1):
                raise RuntimeError('delivery failed')
        with shift_tasks._task_completion_guard('test-db', 1):
            pass


class FakeBot:
    def __init__(self):
        self.messages = []

    def send_message(self, chat_id, text, **kwargs):
        message = SimpleNamespace(message_id=len(self.messages) + 1)
        self.messages.append(('message', str(chat_id), text, kwargs))
        return message

    def send_photo(self, chat_id, photo, **kwargs):
        index = len(self.messages) + 1
        message = SimpleNamespace(
            message_id=index,
            media_group_id=None,
            photo=[SimpleNamespace(
                file_id=f'photo-{index}', file_unique_id=f'photo-unique-{index}',
            )],
        )
        self.messages.append(('photo', str(chat_id), photo, kwargs))
        return message

    def send_video(self, chat_id, video, **kwargs):
        index = len(self.messages) + 1
        message = SimpleNamespace(
            message_id=index,
            media_group_id=None,
            video=SimpleNamespace(
                file_id=f'video-{index}', file_unique_id=f'video-unique-{index}',
            ),
        )
        self.messages.append(('video', str(chat_id), video, kwargs))
        return message

    def send_media_group(self, chat_id, media):
        self.messages.append(('album', str(chat_id), media, {}))
        return [
            SimpleNamespace(
                message_id=100 + index,
                media_group_id='album-result',
                photo=[SimpleNamespace(
                    file_id=f'album-photo-{index}',
                    file_unique_id=f'album-photo-unique-{index}',
                )],
                video=SimpleNamespace(
                    file_id=f'album-video-{index}',
                    file_unique_id=f'album-video-unique-{index}',
                ),
            )
            for index in range(len(media))
        ]

    def edit_message_reply_markup(self, **_kwargs):
        return None

    def edit_message_text(self, *_args, **_kwargs):
        return None

    def answer_callback_query(self, *_args, **_kwargs):
        return None


class ShiftTasksTest(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.db_path = str(Path(self.temp_dir.name) / 'tasks.sqlite3')
        conn = sqlite3.connect(self.db_path)
        with conn:
            conn.execute(
                '''CREATE TABLE broadcasts (
                       id INTEGER PRIMARY KEY AUTOINCREMENT,
                       text TEXT, photo TEXT, time TEXT, freq_type TEXT,
                       freq_days TEXT, status INTEGER DEFAULT 1
                   )'''
            )
            conn.execute(
                '''CREATE TABLE users (
                       ID INTEGER PRIMARY KEY, login TEXT, first_name TEXT,
                       second_name TEXT, nick_name TEXT, status INTEGER,
                       chatid TEXT
                   )'''
            )
            conn.execute(
                '''CREATE TABLE shifts (
                       shift_second_name TEXT, shift_first_name TEXT,
                       dt_shift TEXT, club TEXT, dur REAL, source TEXT,
                       shift_login TEXT, shift_start TEXT, shift_end TEXT
                   )'''
            )
            conn.execute(
                '''CREATE TABLE activity (
                       ID INTEGER PRIMARY KEY AUTOINCREMENT, dtrep TEXT,
                       login TEXT, club TEXT, action TEXT
                   )'''
            )
        conn.close()

    def tearDown(self):
        self.temp_dir.cleanup()

    def _add_shift(self, club='Ленинский', login='@employee'):
        conn = sqlite3.connect(self.db_path)
        with conn:
            conn.execute(
                '''INSERT INTO shifts
                   (dt_shift, club, dur, source, shift_login,
                    shift_start, shift_end)
                   VALUES ('2026-09-01', ?, 10, 'omg_shift', ?,
                           '10:00', '20:00')''',
                (club, login),
            )
        conn.close()

    def test_admin_task_list_hides_reply_keyboard_and_has_create_and_back(self):
        bot = FakeBot()
        message = SimpleNamespace(
            chat=SimpleNamespace(id=123),
            from_user=SimpleNamespace(id=123, username='manager'),
        )
        shift_tasks.initialize_shift_tasks_schema(self.db_path)

        with patch.object(shift_tasks, 'DB_PATH', self.db_path), patch.object(
            shift_tasks,
            'require_role',
            return_value={'status': shift_tasks.ROLE_MANAGER},
        ):
            shift_tasks.show_task_templates(message, bot)

        self.assertTrue(any(
            entry[3].get('reply_markup').__class__.__name__ == 'ReplyKeyboardRemove'
            for entry in bot.messages
            if entry[0] == 'message' and entry[3].get('reply_markup') is not None
        ))
        markup = bot.messages[-1][3]['reply_markup']
        callbacks = [
            button.callback_data
            for row in markup.keyboard
            for button in row
        ]
        self.assertIn('stadmin_create', callbacks)
        self.assertIn('nav:admin', callbacks)

    def test_schema_seeds_editable_cleanliness_and_migrates_deep_cleaning(self):
        conn = sqlite3.connect(self.db_path)
        with conn:
            for broadcast_id in range(1, 13):
                text = 'Обычная рассылка'
                if broadcast_id == 8:
                    text = (
                        'Понедельник - ПЫЛЬ И ПОЛКИ\n'
                        '@omgvr_len @omgvr_mar\nПротереть полки\n'
                        'Ждем фото до/после в чатик )\n'
                        'Срок выполнения задачи: сегодня, до 20:00'
                    )
                if broadcast_id == 10:
                    text = (
                        'Четверг - САНУЗЕЛ ( Для Мар - бэк)\n'
                        '@omgvr_len @omgvr_mar\nТщательно убрать санузел\n'
                        'Срок выполнения задачи: сегодня, до 20:00'
                    )
                conn.execute(
                    '''INSERT INTO broadcasts
                       (id, text, photo, time, freq_type, freq_days, status)
                       VALUES (?, ?, 'None', '13:00', 'custom', '0', 1)''',
                    (broadcast_id, text),
                )
        conn.close()

        shift_tasks.initialize_shift_tasks_schema(self.db_path)

        conn = sqlite3.connect(self.db_path)
        conn.row_factory = sqlite3.Row
        migrated = conn.execute('SELECT * FROM broadcasts WHERE id=8').fetchone()
        cleanliness = conn.execute(
            '''SELECT * FROM broadcasts
               WHERE task_category=?''',
            (shift_tasks.CATEGORY_CLEANLINESS,),
        ).fetchone()
        kashirka = [
            row[0] for row in conn.execute(
                '''SELECT label FROM shift_task_requirements
                   WHERE template_id=? AND club='Каширка' ORDER BY position''',
                (cleanliness['id'],),
            )
        ]
        maryino_special = conn.execute(
            '''SELECT title, clubs_json FROM broadcasts
               WHERE created_by='legacy:10:maryino' '''
        ).fetchone()
        regular_clubs = json.loads(conn.execute(
            'SELECT clubs_json FROM broadcasts WHERE id=10'
        ).fetchone()[0])
        media_columns = {
            row[1] for row in conn.execute('PRAGMA table_info(shift_task_media)')
        }
        conn.close()

        self.assertEqual(migrated['kind'], shift_tasks.KIND_TASK)
        self.assertEqual(json.loads(migrated['clubs_json']), ['Ленинский', 'Марьино'])
        self.assertNotIn('@omgvr_', migrated['text'])
        self.assertNotIn('Срок выполнения', migrated['text'])
        self.assertEqual(cleanliness['time'], '12:00')
        self.assertEqual(cleanliness['due_time'], '20:00')
        self.assertEqual(len(kashirka), 7)
        self.assertIn('Туалет №2', kashirka)
        self.assertEqual(maryino_special['title'], 'Глубокая уборка бэка')
        self.assertEqual(json.loads(maryino_special['clubs_json']), ['Марьино'])
        self.assertEqual(regular_clubs, ['Ленинский'])
        self.assertIn('telegram_message_id', media_columns)
        self.assertIn('media_group_id', media_columns)

    def test_schema_discards_legacy_bot_drafts_and_reopens_instances(self):
        shift_tasks.initialize_shift_tasks_schema(self.db_path)
        self._add_shift()
        shift_tasks.ensure_task_instances(
            '2026-09-01', db_path=self.db_path,
            now=datetime(2026, 9, 1, 12, 0, tzinfo=ZoneInfo('Europe/Moscow')),
        )
        conn = sqlite3.connect(self.db_path)
        instance_id = conn.execute(
            '''SELECT id FROM shift_task_instances
               WHERE occurrence_date='2026-09-01' ORDER BY id LIMIT 1'''
        ).fetchone()[0]
        with conn:
            conn.execute(
                '''UPDATE shift_task_instances
                   SET status='in_progress', started_at='2026-09-01 12:05:00',
                       started_by_login='@employee' WHERE id=?''',
                (instance_id,),
            )
            conn.execute(
                '''INSERT INTO shift_task_drafts
                   (chatid, instance_id, state, updated_at)
                   VALUES ('101', ?, 'collecting', '2026-09-01 12:05:00')''',
                (instance_id,),
            )
            conn.execute(
                '''INSERT INTO shift_task_media (
                       instance_id, telegram_file_id, telegram_file_unique_id,
                       media_type, submitted_by_chatid, created_at, state
                   ) VALUES (?, 'photo-id', 'photo-unique', 'photo', '101',
                             '2026-09-01 12:05:00', 'draft')''',
                (instance_id,),
            )
        conn.close()

        shift_tasks.initialize_shift_tasks_schema(self.db_path)

        conn = sqlite3.connect(self.db_path)
        instance = conn.execute(
            '''SELECT status, started_at, started_by_login
               FROM shift_task_instances WHERE id=?''',
            (instance_id,),
        ).fetchone()
        draft_count = conn.execute(
            'SELECT COUNT(*) FROM shift_task_drafts'
        ).fetchone()[0]
        media_count = conn.execute(
            "SELECT COUNT(*) FROM shift_task_media WHERE state='draft'"
        ).fetchone()[0]
        conn.close()
        self.assertEqual(instance, ('pending', None, None))
        self.assertEqual(draft_count, 0)
        self.assertEqual(media_count, 0)

    def test_scheduler_creates_shared_club_task_and_does_not_duplicate_notifications(self):
        shift_tasks.initialize_shift_tasks_schema(self.db_path)
        conn = sqlite3.connect(self.db_path)
        with conn:
            conn.execute(
                '''INSERT INTO users
                   (ID, login, first_name, second_name, nick_name, status, chatid)
                   VALUES (1, '@employee', 'Иван', 'Иванов', 'Иван', 0, '101')'''
            )
            conn.execute(
                '''INSERT INTO shifts
                   (dt_shift, club, dur, source, shift_login, shift_start, shift_end)
                   VALUES ('2026-09-01', 'Ленинский', 10, 'omg_shift',
                           '@employee', '10:00', '20:00')'''
            )
        conn.close()
        bot = FakeBot()
        now = datetime(2026, 9, 1, 12, 0, tzinfo=ZoneInfo('Europe/Moscow'))

        first = shift_tasks.process_shift_tasks(bot, now=now, db_path=self.db_path)
        second = shift_tasks.process_shift_tasks(bot, now=now, db_path=self.db_path)

        conn = sqlite3.connect(self.db_path)
        instances = conn.execute(
            '''SELECT COUNT(*) FROM shift_task_instances
               WHERE occurrence_date='2026-09-01' AND club='Ленинский' '''
        ).fetchone()[0]
        notifications = conn.execute(
            '''SELECT COUNT(*) FROM shift_task_notifications
               WHERE recipient_chatid='101' AND notification_type='activation' '''
        ).fetchone()[0]
        conn.close()
        self.assertEqual(first, 1)
        self.assertEqual(second, 0)
        self.assertEqual(instances, 1)
        self.assertEqual(notifications, 1)

    def test_delivery_refreshes_replacement_once_and_does_not_poll_between_notifications(self):
        shift_tasks.initialize_shift_tasks_schema(self.db_path)
        self._add_shift()
        conn = sqlite3.connect(self.db_path)
        with conn:
            conn.executemany(
                '''INSERT INTO users (ID, login, first_name, second_name,
                       nick_name, status, chatid) VALUES (?, ?, 'Иван', 'Иванов', 'Иван', 0, ?)''',
                [(1, '@employee', '101'), (2, '@replacement', '102')],
            )
        conn.close()

        def replace(*_args, **_kwargs):
            conn = sqlite3.connect(self.db_path)
            with conn:
                conn.execute("UPDATE shifts SET shift_login='@replacement'")
            conn.close()

        refresh = unittest.mock.Mock(side_effect=replace)
        rasp = types.SimpleNamespace(refresh_shift_schedule=refresh)
        bot = FakeBot()
        now = datetime(2026, 9, 1, 12, 0, tzinfo=ZoneInfo('Europe/Moscow'))
        with patch.dict('sys.modules', {'rasp': rasp}):
            shift_tasks.process_shift_tasks(bot, now=now, db_path=self.db_path, refresh_schedule=True)
            shift_tasks.process_shift_tasks(
                bot, now=now.replace(hour=13), db_path=self.db_path, refresh_schedule=True,
            )
        refresh.assert_called_once()
        self.assertEqual([message[1] for message in bot.messages], ['102'])

    def test_failed_schedule_refresh_defers_delivery(self):
        shift_tasks.initialize_shift_tasks_schema(self.db_path)
        refresh = unittest.mock.Mock(side_effect=RuntimeError('Shift unavailable'))
        bot = FakeBot()
        now = datetime(2026, 9, 1, 12, 0, tzinfo=ZoneInfo('Europe/Moscow'))
        with patch.dict('sys.modules', {'rasp': types.SimpleNamespace(refresh_shift_schedule=refresh)}):
            self.assertEqual(shift_tasks.process_shift_tasks(
                bot, now=now, db_path=self.db_path, refresh_schedule=True,
            ), 0)
        refresh.assert_called_once()
        self.assertEqual(bot.messages, [])

    def test_main_group_announcement_combines_clubs_and_mentions(self):
        shift_tasks.initialize_shift_tasks_schema(self.db_path)
        self._add_shift('Ленинский', '@employee')
        self._add_shift('Марьино', '@second')
        conn = sqlite3.connect(self.db_path)
        with conn:
            conn.execute(
                '''INSERT INTO users
                   (ID, login, first_name, second_name, nick_name, status, chatid)
                   VALUES (1, '@employee', 'Иван', 'Иванов', 'Иван', 0, '101')'''
            )
            conn.execute(
                '''INSERT INTO users
                   (ID, login, first_name, second_name, nick_name, status, chatid)
                   VALUES (2, '@second', 'Пётр', 'Петров', 'Пётр', 0, '102')'''
            )
            conn.execute(
                '''INSERT INTO broadcasts (
                       text, photo, time, freq_type, freq_days, status, kind,
                       title, clubs_json, due_time, announce_main
                   ) VALUES ('Проверить клуб', 'None', '12:00', 'daily', '',
                             1, 'task', 'Проверка клуба', ?, '20:00', 1)''',
                (json.dumps(['Ленинский', 'Марьино'], ensure_ascii=False),),
            )
        conn.close()
        bot = FakeBot()
        now = datetime(2026, 9, 1, 12, 0, tzinfo=ZoneInfo('Europe/Moscow'))

        with patch.object(shift_tasks, 'CHATS', {
            'main_group': '-1002', 'reports': '-1001',
        }):
            shift_tasks.process_shift_tasks(
                bot, now=now, db_path=self.db_path,
            )

        announcements = [
            message for message in bot.messages
            if message[0] == 'message' and message[1] == '-1002'
        ]
        self.assertEqual(len(announcements), 1)
        self.assertIn('@omgvr_len', announcements[0][2])
        self.assertIn('@omgvr_mar', announcements[0][2])

    def test_first_scheduler_run_does_not_backfill_already_expired_tasks(self):
        shift_tasks.initialize_shift_tasks_schema(self.db_path)
        bot = FakeBot()
        now = datetime(2026, 9, 1, 23, 30, tzinfo=ZoneInfo('Europe/Moscow'))

        shift_tasks.process_shift_tasks(bot, now=now, db_path=self.db_path)

        conn = sqlite3.connect(self.db_path)
        count = conn.execute(
            '''SELECT COUNT(*) FROM shift_task_instances
               WHERE occurrence_date='2026-09-01' '''
        ).fetchone()[0]
        conn.close()
        self.assertEqual(count, 0)
        self.assertEqual(bot.messages, [])

    def test_scheduler_does_not_create_tasks_for_club_without_shift(self):
        shift_tasks.initialize_shift_tasks_schema(self.db_path)
        bot = FakeBot()
        now = datetime(2026, 9, 1, 12, 0, tzinfo=ZoneInfo('Europe/Moscow'))

        shift_tasks.process_shift_tasks(bot, now=now, db_path=self.db_path)

        conn = sqlite3.connect(self.db_path)
        count = conn.execute(
            '''SELECT COUNT(*) FROM shift_task_instances
               WHERE occurrence_date='2026-09-01' '''
        ).fetchone()[0]
        conn.close()
        self.assertEqual(count, 0)
        self.assertEqual(bot.messages, [])

    def test_close_warning_is_recorded_once_and_does_not_block(self):
        shift_tasks.initialize_shift_tasks_schema(self.db_path)
        self._add_shift()
        shift_tasks.ensure_task_instances(
            '2026-09-01', db_path=self.db_path,
            now=datetime(2026, 9, 1, 12, 0, tzinfo=ZoneInfo('Europe/Moscow')),
        )
        bot = FakeBot()
        actor = {
            'login': '@employee', 'nick_name': 'Иван', 'chatid': '101',
        }
        chats = {'reports': '-1001', 'main_group': '-1002'}
        with patch.object(shift_tasks, 'CHATS', chats):
            first = shift_tasks.record_close_task_warning(
                bot, 'run-1', 'Ленинский', '2026-09-01', actor,
                db_path=self.db_path,
            )
            second = shift_tasks.record_close_task_warning(
                bot, 'run-1', 'Ленинский', '2026-09-01', actor,
                db_path=self.db_path,
            )

        conn = sqlite3.connect(self.db_path)
        warnings = conn.execute(
            'SELECT COUNT(*) FROM shift_task_close_warnings WHERE run_id=?',
            ('run-1',),
        ).fetchone()[0]
        conn.close()
        report_messages = [item for item in bot.messages if item[1] == '-1001']
        self.assertEqual(first['count'], 1)
        self.assertEqual(second['count'], 1)
        self.assertEqual(warnings, 1)
        self.assertEqual(len(report_messages), 1)

    def test_app_lists_starts_and_completes_existing_task_instance(self):
        shift_tasks.initialize_shift_tasks_schema(self.db_path)
        conn = sqlite3.connect(self.db_path)
        with conn:
            conn.execute(
                '''INSERT INTO users
                   (ID, login, first_name, second_name, nick_name, status, chatid)
                   VALUES (1, '@employee', 'Иван', 'Иванов', 'Иван', 0, '101')'''
            )
            conn.execute(
                '''INSERT INTO shifts
                   (dt_shift, club, dur, source, shift_login, shift_start, shift_end)
                   VALUES ('2026-09-01', 'Ленинский', 10, 'omg_shift',
                           '@employee', '10:00', '20:00')'''
            )
        conn.close()
        now = datetime(2026, 9, 1, 12, 0, tzinfo=ZoneInfo('Europe/Moscow'))
        actor = {
            'chatid': '101', 'login': '@employee', 'nick_name': 'Иван',
            'status': 0,
        }
        tasks = shift_tasks.app_task_list(
            actor, db_path=self.db_path, now=now,
        )
        self.assertTrue(tasks)
        task = shift_tasks.start_app_task(
            actor, tasks[0]['id'], db_path=self.db_path,
        )
        self.assertEqual(task['status'], 'in_progress')

        bot = FakeBot()
        uploads = [{
            'content': b'photo', 'filename': 'report.jpg',
            'media_type': 'photo', 'file_size': 5,
        }] * task['required_attachments']
        with patch.object(shift_tasks, 'CHATS', {
            'reports': '-1001', 'main_group': '-1002',
        }):
            result = shift_tasks.complete_app_task(
                actor, task['id'], uploads, bot, db_path=self.db_path,
            )

        self.assertEqual(result['status'], 'completed')
        with patch.object(shift_tasks, '_send_app_task_report') as resend:
            retry = shift_tasks.complete_app_task(
                actor, task['id'], [], None, db_path=self.db_path,
            )
            self.assertTrue(retry['already_completed'])
            resend.assert_not_called()
        conn = sqlite3.connect(self.db_path)
        stored = conn.execute(
            '''SELECT status, completed_by_login, report_chatid
               FROM shift_task_instances WHERE id=?''',
            (task['id'],),
        ).fetchone()
        media_count = conn.execute(
            '''SELECT COUNT(*) FROM shift_task_media
               WHERE instance_id=? AND state='submitted' ''',
            (task['id'],),
        ).fetchone()[0]
        conn.close()
        self.assertEqual(stored, ('completed', '@employee', '-1001'))
        self.assertEqual(media_count, task['required_attachments'])

    def _night_task_fixture(self):
        shift_tasks.initialize_shift_tasks_schema(self.db_path)
        self._add_shift()
        with closing(sqlite3.connect(self.db_path)) as conn:
            with conn:
                conn.execute(
                    '''INSERT INTO users
                       (ID, login, first_name, nick_name, status, chatid)
                       VALUES (1, '@employee', 'Иван', 'Иван', 0, '101')'''
                )
        actor = {'chatid': '101', 'login': '@employee', 'status': 0}
        tasks = shift_tasks.app_task_list(
            actor, db_path=self.db_path,
            now=datetime(2026, 9, 1, 12, 0, tzinfo=ZoneInfo('Europe/Moscow')),
        )
        self.assertTrue(tasks)
        return actor, tasks[0]

    def test_previous_day_unfinished_tasks_stay_visible_until_one_am(self):
        actor, task = self._night_task_fixture()
        for status in ('pending', 'in_progress', 'completed', 'skipped'):
            with closing(sqlite3.connect(self.db_path)) as conn:
                with conn:
                    conn.execute('UPDATE shift_task_instances SET status=? WHERE id=?', (status, task['id']))
            for hour, minute in ((0, 0), (0, 59), (1, 0), (1, 1)):
                with self.subTest(status=status, hour=hour, minute=minute):
                    tasks = shift_tasks.app_task_list(
                        actor, db_path=self.db_path,
                        now=datetime(2026, 9, 2, hour, minute, tzinfo=ZoneInfo('Europe/Moscow')),
                    )
                    found = next((row for row in tasks if row['id'] == task['id']), None)
                    expected = hour == 0 and status in ('pending', 'in_progress')
                    self.assertEqual(found is not None, expected)
                    if found:
                        self.assertEqual(found['date'], '2026-09-01')
                        self.assertEqual(found['due_at'], task['due_at'])
                        self.assertTrue(found['overdue'])
                        self.assertTrue(found['can_execute'])
        history = shift_tasks.app_task_list(
            actor, scope='history', db_path=self.db_path,
            now=datetime(2026, 9, 2, 1, 0, tzinfo=ZoneInfo('Europe/Moscow')),
        )
        self.assertIn(task['id'], [row['id'] for row in history])

    def test_previous_day_task_can_be_completed_without_next_day_shift(self):
        actor, task = self._night_task_fixture()
        current = datetime(2026, 9, 2, 0, 30, tzinfo=ZoneInfo('Europe/Moscow'))
        with patch.object(shift_tasks, '_now', return_value=current):
            available = shift_tasks.app_task_list(actor, db_path=self.db_path)
            self.assertIn(task['id'], [row['id'] for row in available])
            shift_tasks.start_app_task(actor, task['id'], db_path=self.db_path)
            uploads = [{
                'content': b'photo', 'filename': 'report.jpg',
                'media_type': 'photo', 'file_size': 5,
            }] * task['required_attachments']
            with patch.object(shift_tasks, 'CHATS', {'reports': '-1001'}):
                result = shift_tasks.complete_app_task(
                    actor, task['id'], uploads, FakeBot(), db_path=self.db_path,
                )
            self.assertEqual(result['status'], 'completed')
        with closing(sqlite3.connect(self.db_path)) as conn:
            stored = conn.execute(
                'SELECT occurrence_date, completed_at FROM shift_task_instances WHERE id=?',
                (task['id'],),
            ).fetchone()
        self.assertEqual(stored, ('2026-09-01', '2026-09-02 00:30:00'))

    def test_night_task_access_is_still_scoped_to_employee_and_club(self):
        actor, task = self._night_task_fixture()
        current = datetime(2026, 9, 1, 21, 30, tzinfo=ZoneInfo('UTC'))
        self.assertIn(task['id'], [row['id'] for row in shift_tasks.app_task_list(
            actor, db_path=self.db_path, now=current,
        )])
        other = {'chatid': '999', 'login': '@other', 'status': 0}
        self.assertEqual(shift_tasks.app_task_list(other, db_path=self.db_path, now=current), [])
        other_club_tasks = shift_tasks.app_task_list(
            other, db_path=self.db_path, now=current, emergency_club='Каширка',
        )
        self.assertNotIn(task['id'], [row['id'] for row in other_club_tasks])
        self.assertTrue(all(row['club'] == 'Каширка' for row in other_club_tasks))
        emergency = shift_tasks.app_task_list(
            other, db_path=self.db_path, now=current, emergency_club='Ленинский',
        )
        self.assertIn(task['id'], [row['id'] for row in emergency])

    def test_emergency_club_allows_tasks_without_schedule_and_stays_scoped(self):
        shift_tasks.initialize_shift_tasks_schema(self.db_path)
        now = datetime(2026, 9, 1, 12, 0, tzinfo=ZoneInfo('Europe/Moscow'))
        actor = {
            'chatid': '101', 'login': '@employee', 'nick_name': 'Иван',
            'status': 0,
        }

        regular = shift_tasks.app_task_list(
            actor, db_path=self.db_path, now=now,
        )
        emergency = shift_tasks.app_task_list(
            actor, db_path=self.db_path, now=now,
            emergency_club='Ленинский',
        )

        self.assertEqual(regular, [])
        self.assertTrue(emergency)
        self.assertTrue(all(task['club'] == 'Ленинский' for task in emergency))
        started = shift_tasks.start_app_task(
            actor, emergency[0]['id'], db_path=self.db_path,
            emergency_club='Ленинский',
        )
        self.assertEqual(started['status'], 'in_progress')

        with closing(sqlite3.connect(self.db_path)) as conn:
            other = conn.execute(
                '''SELECT id FROM shift_task_instances
                   WHERE occurrence_date='2026-09-01' AND club<>'Ленинский'
                   ORDER BY id LIMIT 1'''
            ).fetchone()
        self.assertIsNotNone(other)
        with self.assertRaisesRegex(ValueError, 'недоступна'):
            shift_tasks.app_task_report(
                actor, other[0], db_path=self.db_path, now=now,
                emergency_club='Ленинский',
            )

    def test_manager_can_complete_task_without_personal_shift(self):
        shift_tasks.initialize_shift_tasks_schema(self.db_path)
        self._add_shift()
        now = datetime(2026, 9, 1, 12, 0, tzinfo=ZoneInfo('Europe/Moscow'))
        shift_tasks.ensure_task_instances(
            '2026-09-01', db_path=self.db_path, now=now,
        )
        manager = {
            'chatid': '202', 'login': '@manager', 'nick_name': 'Менеджер',
            'status': shift_tasks.ROLE_MANAGER,
        }

        tasks = shift_tasks.app_task_list(
            manager, db_path=self.db_path, now=now,
        )

        self.assertTrue(tasks)
        self.assertTrue(tasks[0]['can_execute'])
        task = shift_tasks.start_app_task(
            manager, tasks[0]['id'], db_path=self.db_path,
        )
        self.assertEqual(task['status'], 'in_progress')
        self.assertTrue(shift_tasks.app_task_report(
            manager, task['id'], db_path=self.db_path, now=now,
        )['can_execute'])
        bot = FakeBot()
        uploads = [{
            'content': b'photo', 'filename': 'report.jpg',
            'media_type': 'photo', 'file_size': 5,
        }] * task['required_attachments']
        with patch.object(shift_tasks, 'CHATS', {'reports': '-1001'}):
            with self.assertRaisesRegex(ValueError, 'Нужно добавить вложений'):
                shift_tasks.complete_app_task(
                    manager, task['id'], [], bot, db_path=self.db_path,
                )
            result = shift_tasks.complete_app_task(
                manager, task['id'], uploads, bot, db_path=self.db_path,
            )
        self.assertEqual(result['status'], 'completed')
        with closing(sqlite3.connect(self.db_path)) as conn:
            stored = conn.execute(
                '''SELECT completed_by_login, completed_by_chatid, report_chatid
                   FROM shift_task_instances WHERE id=?''', (task['id'],),
            ).fetchone()
        self.assertEqual(stored, ('@manager', '202', '-1001'))
        self.assertTrue(bot.messages)

    def test_owner_tasks_remain_read_only(self):
        shift_tasks.initialize_shift_tasks_schema(self.db_path)
        self._add_shift()
        now = datetime(2026, 9, 1, 12, 0, tzinfo=ZoneInfo('Europe/Moscow'))
        owner = {'chatid': '303', 'login': '@owner', 'status': 3}
        tasks = shift_tasks.app_task_list(owner, db_path=self.db_path, now=now)
        self.assertTrue(tasks)
        self.assertFalse(tasks[0]['can_execute'])
        self.assertFalse(shift_tasks.app_task_report(
            owner, tasks[0]['id'], db_path=self.db_path, now=now,
        )['can_execute'])
        for action, args in (
            (shift_tasks.start_app_task, ()),
            (shift_tasks.complete_app_task, ([], None)),
            (shift_tasks.skip_app_task, ('Причина пропуска', None)),
        ):
            with self.subTest(action=action.__name__):
                with self.assertRaisesRegex(ValueError, 'только для просмотра'):
                    action(owner, tasks[0]['id'], *args, db_path=self.db_path)

    def test_manager_can_skip_task_with_reason(self):
        shift_tasks.initialize_shift_tasks_schema(self.db_path)
        self._add_shift()
        now = datetime(2026, 9, 1, 12, 0, tzinfo=ZoneInfo('Europe/Moscow'))
        manager = {'chatid': '202', 'login': '@manager', 'status': 2}
        task = shift_tasks.app_task_list(
            manager, db_path=self.db_path, now=now,
        )[0]
        with patch.object(shift_tasks, 'CHATS', {'reports': '-1001'}):
            shift_tasks.skip_app_task(
                manager, task['id'], 'Клуб недоступен', FakeBot(),
                db_path=self.db_path,
            )
        with closing(sqlite3.connect(self.db_path)) as conn:
            stored = conn.execute(
                '''SELECT status, skipped_by_login, skip_reason
                   FROM shift_task_instances WHERE id=?''', (task['id'],),
            ).fetchone()
        self.assertEqual(stored, ('skipped', '@manager', 'Клуб недоступен'))

    def test_management_can_open_submitted_task_media(self):
        shift_tasks.initialize_shift_tasks_schema(self.db_path)
        self._add_shift()
        now = datetime(2026, 9, 1, 12, 0, tzinfo=ZoneInfo('Europe/Moscow'))
        task_id = shift_tasks.ensure_task_instances(
            '2026-09-01', db_path=self.db_path, now=now,
        )[0]
        conn = sqlite3.connect(self.db_path)
        with conn:
            conn.execute(
                '''UPDATE shift_task_instances
                   SET status='completed', completed_at=?,
                       completed_by_login='@employee', completed_by_name='Иван',
                       report_chatid='-100123', report_message_ids='["45"]'
                   WHERE id=?''',
                ('2026-09-01 12:30:00', task_id),
            )
            conn.execute(
                '''INSERT INTO shift_task_media (
                       instance_id, telegram_file_id, telegram_file_unique_id,
                       media_type, file_size, submitted_by_chatid, created_at,
                       state)
                   VALUES (?, 'photo-file', 'photo-unique', 'photo', 100,
                           '101', '2026-09-01 12:30:00', 'submitted')''',
                (task_id,),
            )
        conn.close()
        manager = {
            'chatid': '202', 'login': '@manager', 'status': 2,
        }

        report = shift_tasks.app_task_report(
            manager, task_id, db_path=self.db_path, now=now,
        )
        media = shift_tasks.app_task_media_file(
            manager, task_id, report['media'][0]['id'], db_path=self.db_path,
        )

        self.assertEqual(report['media_count'], 1)
        self.assertEqual(report['report_message_ids'], ['45'])
        self.assertEqual(media['telegram_file_id'], 'photo-file')

    def test_information_broadcast_can_be_converted_without_copy(self):
        shift_tasks.initialize_shift_tasks_schema(self.db_path)
        conn = sqlite3.connect(self.db_path)
        with conn:
            cursor = conn.execute(
                '''INSERT INTO broadcasts
                   (text, photo, time, freq_type, freq_days, status, kind)
                   VALUES ('Проверить склад', 'photo-id', '12:00',
                           'custom', '13', 1, 'information')'''
            )
            broadcast_id = cursor.lastrowid
        conn.close()
        shift_tasks._task_admin_drafts[101] = {
            'conversion_broadcast_id': broadcast_id,
            'instructions': 'Проверить склад',
            'time': '12:00', 'freq_type': 'custom', 'freq_days': '13',
            'title': 'Проверка склада', 'clubs': ['Ленинский'],
            'due_time': '18:00', 'created_by': '@manager',
        }
        with patch.object(shift_tasks, 'DB_PATH', self.db_path):
            shift_tasks._save_task_template(101, FakeBot(), False)

        conn = sqlite3.connect(self.db_path)
        row = conn.execute(
            '''SELECT id, kind, text, photo, time, freq_type, freq_days,
                      title, clubs_json, due_time
               FROM broadcasts WHERE id=?''',
            (broadcast_id,),
        ).fetchone()
        count = conn.execute('SELECT COUNT(*) FROM broadcasts').fetchone()[0]
        conn.close()
        self.assertEqual(count, 2)  # системная задача чистоты + эта запись
        self.assertEqual(row[0], broadcast_id)
        self.assertEqual(row[1], shift_tasks.KIND_TASK)
        self.assertEqual(row[2:7], (
            'Проверить склад', 'photo-id', '12:00', 'custom', '13',
        ))
        self.assertEqual(row[7], 'Проверка склада')
        self.assertEqual(json.loads(row[8]), ['Ленинский'])
        self.assertEqual(row[9], '18:00')

    def test_task_notification_opens_shift_tasks_webapp(self):
        with (
            patch.object(shift_tasks, 'KPI_WEBAPP_URL', 'https://bot.omg-vr.ru/'),
            patch('builtins.open', side_effect=OSError),
        ):
            markup = shift_tasks._task_markup(17)
        button = markup.keyboard[0][0]
        self.assertEqual(button.web_app.url, 'https://bot.omg-vr.ru/shift/tasks?task=17')

    def test_task_notification_has_no_bot_execution_fallback(self):
        with (
            patch.object(shift_tasks, 'KPI_WEBAPP_URL', ''),
            patch('builtins.open', side_effect=OSError),
        ):
            markup = shift_tasks._task_markup(17)
        self.assertIsNone(markup)


if __name__ == '__main__':
    unittest.main()
