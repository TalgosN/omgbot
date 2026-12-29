import sqlite3
import tempfile
import unittest
from pathlib import Path

import kpi_calculator


def create_legacy_schema(db_path):
    conn = sqlite3.connect(db_path)
    conn.executescript(
        '''
        CREATE TABLE users (
            ID INTEGER PRIMARY KEY,
            login TEXT,
            first_name TEXT,
            second_name TEXT,
            nick_name TEXT,
            status INTEGER
        );
        CREATE TABLE shifts (
            shift_second_name TEXT,
            shift_first_name TEXT,
            dt_shift TEXT,
            club TEXT,
            dur REAL,
            source TEXT,
            shift_login TEXT
        );
        CREATE TABLE anketi (
            ID INTEGER PRIMARY KEY,
            id_ank INTEGER,
            dt_ank TEXT,
            club_ank TEXT
        );
        CREATE TABLE afterparty (
            ID INTEGER PRIMARY KEY,
            dt_rep TEXT,
            who TEXT,
            club TEXT,
            desc TEXT,
            status TEXT
        );
        CREATE TABLE birthday (
            ID INTEGER PRIMARY KEY,
            dt_rep TEXT,
            who TEXT,
            club TEXT,
            desc TEXT,
            status TEXT
        );
        CREATE TABLE initiative (
            ID INTEGER PRIMARY KEY,
            dt_rep TEXT,
            who TEXT,
            club TEXT,
            desc TEXT,
            status TEXT
        );
        CREATE TABLE sert (
            ID INTEGER PRIMARY KEY,
            num TEXT,
            d_rep TEXT,
            who TEXT,
            bonus REAL
        );
        CREATE TABLE abik (
            ID INTEGER PRIMARY KEY,
            num TEXT,
            d_rep TEXT,
            who TEXT,
            bonus REAL
        );
        CREATE TABLE penalty (
            ID INTEGER PRIMARY KEY,
            dt TEXT,
            name TEXT,
            desc TEXT
        );
        CREATE TABLE reviews (
            ID INTEGER PRIMARY KEY,
            who TEXT,
            d_rep TEXT,
            amount REAL,
            desc TEXT
        );
        '''
    )
    conn.commit()
    conn.close()


class KpiCalculatorTest(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.db_path = str(Path(self.temp_dir.name) / 'kpi.sqlite')
        create_legacy_schema(self.db_path)

    def tearDown(self):
        self.temp_dir.cleanup()

    def test_shift_time_schema_migration_is_idempotent(self):
        kpi_calculator.initialize_shift_time_schema(self.db_path)
        kpi_calculator.initialize_shift_time_schema(self.db_path)

        conn = sqlite3.connect(self.db_path)
        try:
            columns = {
                row[1] for row in conn.execute('PRAGMA table_info(shifts)')
            }
        finally:
            conn.close()

        self.assertIn('shift_start', columns)
        self.assertIn('shift_end', columns)

    def test_calculates_sheet_formula_and_weighted_shifts(self):
        conn = sqlite3.connect(self.db_path)
        conn.execute(
            "INSERT INTO users VALUES (1, '@Alice', 'Алиса', 'Иванова', 'Алиса', 0)"
        )
        conn.executemany(
            "INSERT INTO shifts VALUES (?, ?, ?, ?, ?, ?, ?)",
            [
                ('Иванова', 'Алиса', '2026-07-06', 'Дмитровка', 6.0, 'test', '@Alice'),
                ('Иванова', 'Алиса', '2026-07-06', 'Дмитровка', 3.0, 'test', '@Alice'),
                ('Иванова', 'Алиса', '2026-07-11', 'Дмитровка', 6.0, 'test', '@Alice'),
            ],
        )
        conn.executemany(
            "INSERT INTO anketi VALUES (?, ?, ?, ?)",
            [
                (1, 101, '2026-07-06', 'Дмитровка'),
                (2, 102, '2026-07-06', 'Дмитровка'),
            ],
        )
        conn.execute(
            "INSERT INTO afterparty VALUES (1, '2026-07-06', '@Alice', 'Дмитровка', '', 'Одобрено')"
        )
        conn.execute(
            "INSERT INTO initiative VALUES (1, '2026-07-06', '@Alice', 'Дмитровка', '', 'Одобрено')"
        )
        conn.execute(
            "INSERT INTO birthday VALUES (1, '2026-07-06', '@Alice', 'Дмитровка', '', 'Одобрено')"
        )
        conn.execute(
            "INSERT INTO sert VALUES (1, '3000', '2026-07-06', '@Alice', 1000)"
        )
        conn.execute(
            "INSERT INTO abik VALUES (1, '100', '2026-07-06', '@Alice', 5000)"
        )
        conn.execute(
            "INSERT INTO reviews VALUES (1, '@Alice', '2026-07-06', 1, '')"
        )
        conn.execute(
            "INSERT INTO penalty VALUES (1, '2026-07-06', '@Alice', 'Опоздание')"
        )
        conn.commit()
        conn.close()

        kpi_calculator.initialize_kpi_calculation_schema(self.db_path)
        kpi_calculator.set_monthly_stream(
            '@Alice',
            '2026-07-01',
            True,
            '@manager',
            db_path=self.db_path,
        )
        row = kpi_calculator.calculate_monthly_kpi(
            '2026-07-15',
            db_path=self.db_path,
            employee_logins=['@Alice'],
        )[0]
        daily_row = kpi_calculator.calculate_daily_kpi_series(
            '2026-07',
            '2026-07-31',
            db_path=self.db_path,
            employee_logins=['@Alice'],
        )[-1]['employees'][0]

        self.assertAlmostEqual(row['shifts'], 2.5)
        self.assertAlmostEqual(row['weighted_shifts'], 3.5)
        self.assertEqual(row['forms'], 2)
        self.assertEqual(row['forms_plan_per_shift'], 1)
        self.assertEqual(row['forms_target'], 2.5)
        self.assertEqual(row['penalties'], 1)
        self.assertTrue(row['stream'])
        self.assertEqual(row['birthdays'], 1)
        self.assertAlmostEqual(row['initiatives_pct'], 0.1)
        self.assertEqual(row['initiative_bonus_per_item'], 0.1)
        self.assertAlmostEqual(row['total_pct'], 2.5033333333)
        self.assertAlmostEqual(row['weighted_pct'], row['total_pct'] * 2.5 / 3.5)
        self.assertNotIn('amount', row)
        self.assertEqual(row['rank'], 1)
        self.assertEqual(row['zone'], '🟢')
        self.assertAlmostEqual(daily_row['total_pct'], row['total_pct'])
        self.assertAlmostEqual(daily_row['weighted_shifts'], row['weighted_shifts'])

    def test_birthday_hashtags_in_month_and_daily_series(self):
        conn = sqlite3.connect(self.db_path)
        conn.executescript(
            """
            INSERT INTO users VALUES (1, '@Alice', 'Алиса', 'Иванова', 'Алиса', 0);
            INSERT INTO birthday VALUES
                (1, '2026-07-01', '@Alice', '', '', 'Одобрено'),
                (2, '2026-07-01', '@Alice', '', '', 'Отклонено');
            CREATE TABLE hashtag_events (
                telegram TEXT, hashtag TEXT, event_date TEXT, status TEXT, source TEXT
            );
            INSERT INTO hashtag_events VALUES
                ('@Alice', '#др', '2026-07-01', 'applied', 'legacy_birthday'),
                ('@alice', '#др', '2026-07-02', 'applied', 'local_hashtag'),
                ('@Alice', '#др', '2026-07-02', 'applied', 'omg_shift'),
                ('@Alice', '#др', '2026-07-02', 'failed', 'omg_shift'),
                ('@Alice', '#др', '2026-07-02', 'pending', 'omg_shift'),
                ('@Alice', '#другое', '2026-07-02', 'applied', 'omg_shift'),
                ('@Alice', '#др', '2026-07-03', 'applied', 'omg_shift');
            """
        )
        conn.close()
        options = dict(db_path=self.db_path, employee_logins=['@Alice'])
        row = kpi_calculator.calculate_monthly_kpi(
            '2026-07', period_end='2026-07-02', **options
        )[0]
        series = kpi_calculator.calculate_daily_kpi_series(
            '2026-07', '2026-07-02', **options
        )
        self.assertEqual(row['birthdays'], 3)
        self.assertEqual([day['employees'][0]['birthdays'] for day in series], [1, 3])

    def test_selected_day_limits_facts_and_shifts_only(self):
        club = next(iter(kpi_calculator.DEFAULT_CLUB_WEIGHTS))
        conn = sqlite3.connect(self.db_path)
        conn.execute(
            "INSERT INTO users VALUES (1, '@employee', 'Test', 'User', 'Tester', 0)"
        )
        conn.executemany(
            "INSERT INTO shifts VALUES ('User', 'Test', ?, ?, 6, 'test', '@employee')",
            [
                ('2026-07-05', club),
                ('2026-07-20', club),
            ],
        )
        conn.executemany(
            "INSERT INTO reviews VALUES (?, '@employee', ?, 1, ?)",
            [
                (1, '2026-07-05', 'Первый отзыв'),
                (2, '2026-07-20', 'Второй отзыв'),
            ],
        )
        conn.commit()
        conn.close()

        kpi_calculator.initialize_kpi_calculation_schema(self.db_path)
        kpi_calculator.add_penalty(
            '@employee',
            '2026-07',
            'Штраф месяца',
            '@manager',
            db_path=self.db_path,
        )
        kpi_calculator.set_monthly_stream(
            '@employee',
            '2026-07',
            True,
            '@manager',
            db_path=self.db_path,
        )

        early = kpi_calculator.calculate_monthly_kpi(
            '2026-07',
            db_path=self.db_path,
            employee_logins=['@employee'],
            period_end='2026-07-10',
        )[0]
        full = kpi_calculator.calculate_monthly_kpi(
            '2026-07',
            db_path=self.db_path,
            employee_logins=['@employee'],
            period_end='2026-07-31',
        )[0]

        self.assertEqual(early['reviews'], 1)
        self.assertEqual(early['shifts'], 1)
        self.assertEqual(full['reviews'], 2)
        self.assertEqual(full['shifts'], 2)
        self.assertEqual(early['penalty_impact'], 0.10)
        self.assertEqual(early['stream_bonus'], 0.05)

    def test_dynamic_hashtag_summary_counts_events_and_hides_money(self):
        conn = sqlite3.connect(self.db_path)
        conn.executescript(
            '''
            CREATE TABLE hashtag_events (
                id INTEGER PRIMARY KEY,
                telegram TEXT NOT NULL,
                hashtag TEXT NOT NULL,
                value REAL,
                value_unit TEXT,
                comment TEXT,
                event_date TEXT NOT NULL,
                club TEXT,
                status TEXT NOT NULL,
                source TEXT NOT NULL
            );
            '''
        )
        conn.executemany(
            '''
            INSERT INTO hashtag_events VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ''',
            [
                (1, '@Alice', '#автосим', 500, 'rubles', '', '2026-07-05', None, 'applied', 'api'),
                (2, '@Alice', '#автосим', 700, 'rubles', '', '2026-07-06', None, 'applied', 'api'),
                (3, '@Alice', '#двойная', 2, 'hours', 'Вечер', '2026-07-07', 'Марьино', 'applied', 'api'),
                (4, '@Alice', '#др', 500, 'rubles', '', '2026-07-08', None, 'pending', 'api'),
                (5, '@Alice', '#новый', 3, 'points', '', '2026-08-01', None, 'applied', 'api'),
            ],
        )
        conn.commit()
        conn.close()

        summaries = kpi_calculator.get_hashtag_summaries(
            ['@Alice'],
            '2026-07',
            period_end='2026-07-31',
            db_path=self.db_path,
        )['@alice']
        entries = kpi_calculator.get_hashtag_entries(
            '@Alice',
            '2026-07',
            '#автосим',
            period_end='2026-07-31',
            db_path=self.db_path,
        )

        self.assertEqual(
            summaries,
            [
                {
                    'hashtag': '#автосим',
                    'count': 2,
                    'total_value': None,
                    'value_unit': None,
                },
                {
                    'hashtag': '#двойная',
                    'count': 1,
                    'total_value': 2.0,
                    'value_unit': 'hours',
                },
            ],
        )
        self.assertEqual(len(entries), 2)
        self.assertIsNone(entries[0]['value'])
        self.assertIsNone(entries[0]['value_unit'])

    def test_legacy_metric_price_column_is_removed(self):
        conn = sqlite3.connect(self.db_path)
        conn.execute(
            '''
            CREATE TABLE kpi_metric_settings (
                metric TEXT NOT NULL,
                effective_month DATE NOT NULL,
                price REAL NOT NULL,
                plan REAL NOT NULL,
                updated_by TEXT,
                updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
                PRIMARY KEY (metric, effective_month)
            )
            '''
        )
        conn.execute(
            "INSERT INTO kpi_metric_settings "
            "(metric, effective_month, price, plan) VALUES ('Отзывы', '1970-01-01', 100, 0.25)"
        )
        conn.commit()
        conn.close()

        kpi_calculator.initialize_kpi_calculation_schema(self.db_path)

        conn = sqlite3.connect(self.db_path)
        columns = {
            row[1]
            for row in conn.execute('PRAGMA table_info(kpi_metric_settings)')
        }
        conn.close()
        self.assertNotIn('price', columns)

    def test_owner_settings_apply_from_selected_month(self):
        july = kpi_calculator.get_kpi_settings(
            '2026-07',
            db_path=self.db_path,
        )
        metrics = {
            item['metric']: item['value']
            for item in july['metrics']
        }
        clubs = {
            item['club']: (
                item['weekday_weight'],
                item['weekend_weight'],
            )
            for item in july['clubs']
        }
        metrics['Отзывы'] = 0.5
        metrics['Инициативы'] = 0.2
        first_club = next(iter(clubs))
        clubs[first_club] = (1.1, 2.2)

        august = kpi_calculator.save_kpi_settings(
            '2026-08',
            metrics,
            clubs,
            '@owner',
            db_path=self.db_path,
        )
        july_after = kpi_calculator.get_kpi_settings(
            '2026-07',
            db_path=self.db_path,
        )

        august_metrics = {
            item['metric']: item
            for item in august['metrics']
        }
        july_metrics = {
            item['metric']: item
            for item in july_after['metrics']
        }
        self.assertEqual(august_metrics['Отзывы']['value'], 0.5)
        self.assertEqual(august_metrics['Инициативы']['value'], 0.2)
        self.assertEqual(august_metrics['Отзывы']['updated_by'], '@owner')
        self.assertEqual(july_metrics['Отзывы']['value'], 0.25)

    def test_metric_entries_return_records_up_to_selected_day(self):
        conn = sqlite3.connect(self.db_path)
        conn.execute(
            "INSERT INTO reviews VALUES (1, '@employee', '2026-07-05', 2, 'Хороший отзыв')"
        )
        conn.execute(
            "INSERT INTO reviews VALUES (2, '@employee', '2026-07-20', 1, 'Поздний отзыв')"
        )
        conn.commit()
        conn.close()

        entries = kpi_calculator.get_metric_entries(
            '@employee',
            '2026-07',
            'reviews',
            period_end='2026-07-10',
            db_path=self.db_path,
        )

        self.assertEqual(len(entries), 1)
        self.assertEqual(entries[0]['date'], '2026-07-05')
        self.assertEqual(entries[0]['description'], 'Хороший отзыв')
        self.assertEqual(entries[0]['source'], 'Локальная база KPI')

    def test_freshness_returns_latest_metric_and_shift_dates(self):
        conn = sqlite3.connect(self.db_path)
        conn.execute(
            "INSERT INTO users VALUES (1, '@employee', 'Test', 'User', 'Tester', 0)"
        )
        conn.execute(
            "INSERT INTO shifts VALUES ('User', 'Test', '2026-07-08', "
            "'Дмитровка', 6, 'test', '@employee')"
        )
        conn.execute(
            "INSERT INTO reviews VALUES (1, '@employee', '2026-07-09', 1, '')"
        )
        conn.commit()
        conn.close()

        freshness = kpi_calculator.get_kpi_freshness(
            '2026-07',
            period_end='2026-07-15',
            db_path=self.db_path,
        )

        self.assertEqual(freshness['latest_metric_date'], '2026-07-09')
        self.assertEqual(freshness['latest_shift_date'], '2026-07-08')

    def test_zones_are_relative_to_average_for_employees_with_shifts(self):
        conn = sqlite3.connect(self.db_path)
        users = [
            (1, '@green', 'Green', 'User', 'Green', 0),
            (2, '@yellow', 'Yellow', 'User', 'Yellow', 0),
            (3, '@red', 'Red', 'User', 'Red', 0),
            (4, '@idle', 'Idle', 'User', 'Idle', 0),
        ]
        conn.executemany("INSERT INTO users VALUES (?, ?, ?, ?, ?, ?)", users)
        for user_id, login, first_name, second_name, _nickname, _status in users[:3]:
            conn.execute(
                "INSERT INTO shifts VALUES (?, ?, '2026-07-06', 'Дмитровка', 6, 'test', ?)",
                (second_name, first_name, login),
            )
        conn.executemany(
            "INSERT INTO reviews VALUES (?, ?, '2026-07-06', ?, '')",
            [
                (1, '@green', 0.9),
                (2, '@yellow', 0.5625),
                (3, '@red', 0.375),
            ],
        )
        conn.commit()
        conn.close()

        rows = kpi_calculator.calculate_monthly_kpi(
            '2026-07',
            db_path=self.db_path,
        )
        by_login = {row['login']: row for row in rows}

        self.assertEqual(by_login['@green']['zone'], '🟢')
        self.assertEqual(by_login['@yellow']['zone'], '🟡')
        self.assertEqual(by_login['@red']['zone'], '🔴')
        self.assertEqual(by_login['@idle']['zone'], '⚪')
        self.assertEqual(by_login['@green']['rank'], 1)
        self.assertEqual(by_login['@yellow']['rank'], 2)
        self.assertEqual(by_login['@red']['rank'], 3)
        self.assertIsNone(by_login['@idle']['rank'])

    def test_comparison_ignores_legacy_rank_for_employee_without_shifts(self):
        differences = kpi_calculator.compare_with_sheet(
            [{'login': '@idle', 'shifts': 0, 'rank': None}],
            [{'login': '@idle', 'shifts': 0, 'rank': 19}],
        )

        self.assertEqual(differences, [])

    def test_month_can_be_reopened_and_reclosed_with_replaced_snapshot(self):
        kpi_calculator.initialize_kpi_calculation_schema(self.db_path)

        closed = kpi_calculator.set_month_status(
            '2026-07',
            True,
            '@manager',
            db_path=self.db_path,
            snapshot={'revision': 1},
        )
        reopened = kpi_calculator.set_month_status(
            '2026-07',
            False,
            '@manager',
            db_path=self.db_path,
        )
        reclosed = kpi_calculator.set_month_status(
            '2026-07',
            True,
            '@manager',
            db_path=self.db_path,
            snapshot={'revision': 2},
        )

        self.assertTrue(closed['is_closed'])
        self.assertFalse(reopened['is_closed'])
        self.assertEqual(reopened['updated_by_login'], '@manager')
        self.assertEqual(reopened['snapshot'], {'revision': 1})
        self.assertTrue(reclosed['is_closed'])
        self.assertEqual(reclosed['snapshot'], {'revision': 2})
        self.assertIsNotNone(reclosed['snapshot_created_at'])

    def test_penalty_cancellation_keeps_audit_and_removes_impact(self):
        conn = sqlite3.connect(self.db_path)
        conn.execute(
            "INSERT INTO users VALUES (1, '@employee', 'Test', 'User', 'Tester', 0)"
        )
        conn.commit()
        conn.close()

        penalty_id = kpi_calculator.add_penalty(
            '@employee',
            '2026-07',
            'Опоздание',
            '@manager',
            db_path=self.db_path,
        )
        self.assertTrue(kpi_calculator.cancel_penalty(
            penalty_id,
            '@owner',
            'Ошибочное начисление',
            db_path=self.db_path,
        ))
        row = kpi_calculator.calculate_monthly_kpi(
            '2026-07',
            db_path=self.db_path,
            employee_logins=['@employee'],
        )[0]
        self.assertEqual(row['penalties'], 0)
        self.assertEqual(row['penalty_impact'], 0)

        conn = sqlite3.connect(self.db_path)
        audit = conn.execute(
            '''
            SELECT status, created_by_login, cancelled_by_login, cancel_reason
            FROM kpi_penalties WHERE id=?
            ''',
            (penalty_id,),
        ).fetchone()
        conn.close()
        self.assertEqual(
            audit,
            ('cancelled', '@manager', '@owner', 'Ошибочное начисление'),
        )

    def test_legacy_penalty_migration_is_idempotent(self):
        conn = sqlite3.connect(self.db_path)
        conn.execute(
            "INSERT INTO penalty VALUES (7, '2026-06-15', '@employee', 'Старый штраф')"
        )
        conn.commit()
        conn.close()

        kpi_calculator.initialize_kpi_calculation_schema(self.db_path)
        kpi_calculator.initialize_kpi_calculation_schema(self.db_path)

        conn = sqlite3.connect(self.db_path)
        rows = conn.execute(
            "SELECT employee_login, period_month, reason, source_key FROM kpi_penalties"
        ).fetchall()
        conn.close()
        self.assertEqual(
            rows,
            [('@employee', '2026-06-01', 'Старый штраф', 'legacy-db:7')],
        )

    def test_custom_goals_use_profile_shift_share(self):
        physical_club = next(iter(kpi_calculator.PHYSICAL_KPI_CLUBS))
        conn = sqlite3.connect(self.db_path)
        conn.execute(
            "INSERT INTO users VALUES (1, '@employee', 'Test', 'User', 'Tester', 0)"
        )
        conn.executemany(
            "INSERT INTO shifts VALUES ('User', 'Test', ?, ?, ?, 'test', '@employee')",
            [
                ('2026-07-05', physical_club, 18),
                ('2026-07-06', 'Коллцентр', 6),
            ],
        )
        conn.execute(
            '''CREATE TABLE hashtag_events (
                   telegram TEXT, hashtag TEXT, value REAL,
                   event_date TEXT, status TEXT
               )'''
        )
        conn.executemany(
            "INSERT INTO hashtag_events VALUES ('@employee', ?, ?, '2026-07-06', 'applied')",
            [('#клубцель', 3), ('#кццель', 1)],
        )
        conn.commit()
        conn.close()

        kpi_calculator.save_custom_goal('2026-07', {
            'name': 'Цель клуба', 'hashtag': '#клубцель',
            'calculation_type': 'per_shift_target', 'audience': 'physical',
            'unit_label': 'шт.', 'value': 1, 'contribution_pct': 0.2,
        }, '@owner', db_path=self.db_path)
        kpi_calculator.save_custom_goal('2026-07', {
            'name': 'Цель КЦ', 'hashtag': '#кццель',
            'calculation_type': 'monthly_target', 'audience': 'callcenter',
            'unit_label': 'шт.', 'value': 2, 'contribution_pct': 0.2,
        }, '@owner', db_path=self.db_path)

        row = kpi_calculator.calculate_monthly_kpi(
            '2026-07', db_path=self.db_path, employee_logins=['@employee'],
        )[0]
        daily_row = kpi_calculator.calculate_daily_kpi_series(
            '2026-07', '2026-07-06', db_path=self.db_path,
            employee_logins=['@employee'],
        )[-1]['employees'][0]
        self.assertAlmostEqual(row['custom_goals_pct'], 0.175)
        self.assertAlmostEqual(daily_row['custom_goals_pct'], 0.175)
        by_hashtag = {goal['hashtag']: goal for goal in row['custom_goals']}
        self.assertAlmostEqual(by_hashtag['#клубцель']['shift_share'], 0.75)
        self.assertAlmostEqual(by_hashtag['#клубцель']['actual_contribution_pct'], 0.15)
        self.assertAlmostEqual(by_hashtag['#кццель']['shift_share'], 0.25)
        self.assertAlmostEqual(by_hashtag['#кццель']['actual_contribution_pct'], 0.025)

    def test_custom_goal_versions_and_reserved_hashtags(self):
        goal_key = kpi_calculator.save_custom_goal('2026-07', {
            'name': 'Повторы', 'hashtag': '#повторы',
            'calculation_type': 'per_unit', 'audience': 'all',
            'unit_label': 'шт.', 'value': 1, 'contribution_pct': 0.05,
        }, '@owner', db_path=self.db_path)
        kpi_calculator.save_custom_goal('2026-08', {
            'goal_key': goal_key, 'name': 'Повторы', 'hashtag': '#повторы',
            'calculation_type': 'per_unit', 'audience': 'all',
            'unit_label': 'шт.', 'value': 1, 'contribution_pct': 0.1,
        }, '@owner', db_path=self.db_path)

        july = kpi_calculator.get_kpi_settings('2026-07', self.db_path)
        august = kpi_calculator.get_kpi_settings('2026-08', self.db_path)
        self.assertEqual(july['custom_goals'][0]['contribution_pct'], 0.05)
        self.assertEqual(august['custom_goals'][0]['contribution_pct'], 0.1)
        with self.assertRaisesRegex(ValueError, 'встроенным показателем'):
            kpi_calculator.save_custom_goal('2026-08', {
                'name': 'Конфликт', 'hashtag': '#серт',
                'calculation_type': 'per_unit', 'audience': 'all',
                'unit_label': 'шт.', 'value': 1, 'contribution_pct': 0.1,
            }, '@owner', db_path=self.db_path)


if __name__ == '__main__':
    unittest.main()
