import importlib.util
import sqlite3
import sys
import tempfile
import types
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch


def load_kpi_module():
    telebot = types.ModuleType("telebot")
    telebot.__all__ = []
    constants = types.ModuleType("constants")
    constants.__all__ = ["CHATS", "SHIFTON_API_URL", "SHIFTON_API_TOKEN", "TEXTS"]
    constants.CHATS = {}
    constants.SHIFTON_API_URL = "http://shifton.test"
    constants.SHIFTON_API_TOKEN = "test-token"
    constants.TEXTS = {"aff": ["Готово"], "penalty_phrases": ["Штраф записан"]}
    sheets = types.ModuleType("sheets")
    sheets.__all__ = []
    pytz = types.ModuleType("pytz")
    pytz.timezone = lambda _name: timezone(timedelta(hours=3))

    modules = {
        "telebot": telebot,
        "constants": constants,
        "pygsheets": types.ModuleType("pygsheets"),
        "pandas": types.ModuleType("pandas"),
        "pytz": pytz,
        "sql_scripts": types.ModuleType("sql_scripts"),
        "sheets": sheets,
    }
    with patch.dict(sys.modules, modules):
        spec = importlib.util.spec_from_file_location("kpi_under_test", "kpi.py")
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
    return module


class KpiTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.kpi = load_kpi_module()

    def message(self, text):
        return SimpleNamespace(
            text=text,
            id=101,
            message_id=101,
            chat=SimpleNamespace(id=-100500),
            from_user=SimpleNamespace(username="employee"),
        )

    def test_supported_hashtags(self):
        self.assertEqual(set(self.kpi.kpi_dict), {
            "#серт", "#абик", "#штраф", "#продление",
            "#инициатива", "#отзывы",
        })

    def test_init_keeps_forms_and_shifts_without_kpi_sheet_sync(self):
        with patch.object(self.kpi, "read_ank_table") as read_forms, \
                patch.object(self.kpi, "read_shifts") as read_shifts, \
                patch.object(self.kpi, "write_data") as write_data, \
                patch.object(self.kpi, "run_kpi_shadow_cycle") as shadow_cycle:
            self.kpi.init()

        read_forms.assert_called_once_with()
        read_shifts.assert_called_once_with()
        write_data.assert_not_called()
        shadow_cycle.assert_not_called()

    def test_update_kpi_refreshes_only_forms(self):
        with patch.object(self.kpi, "read_ank_table") as read_forms, \
                patch.object(self.kpi, "write_data") as write_data:
            self.kpi.update_kpi()

        read_forms.assert_called_once_with()
        write_data.assert_not_called()

    def test_form_import_accepts_mixed_russian_dates_without_swapping_day_and_month(self):
        import pandas as pd

        values = {
            'B': [['ID']] + [[number] for number in range(1, 9)],
            'C': [['Клуб']] + [['Мариэль']] * 8,
            'K': [['Дата'], ['11.10.2026'], ['11/10/2026'], [' 11/10/2026 '],
                  ['21/10/2026'], ['10/11/2026'], ['31/02/2026'], [''], ['01/01/2026']],
        }
        worksheet = Mock(rows=9)
        worksheet.get_values_batch.return_value = [
            [b + c for b, c in zip(values['B'], values['C'])], values['K'],
        ]
        client = Mock()
        client.open_by_key.return_value.worksheet_by_title.return_value = worksheet
        with tempfile.TemporaryDirectory() as directory:
            db_path = Path(directory) / 'forms.sqlite'
            with patch.object(self.kpi, 'pd', pd), patch.object(
                self.kpi.pygsheets, 'authorize', return_value=client, create=True
            ):
                data = self.kpi.read_ank_table(db_path=db_path)
            conn = sqlite3.connect(db_path)
            try:
                rows = conn.execute(
                    'SELECT id_ank, date(dt_ank), club_ank FROM anketi ORDER BY id_ank'
                ).fetchall()
            finally:
                conn.close()

        self.assertEqual(rows, [
            (1, '2026-10-11', 'Марьино'),
            (2, '2026-10-11', 'Марьино'),
            (3, '2026-10-11', 'Марьино'),
            (4, '2026-10-21', 'Марьино'),
            (5, '2026-11-10', 'Марьино'),
            (8, '2026-01-01', 'Марьино'),
        ])
        self.assertTrue(pd.isna(data.loc[6, 'Date']))
        self.assertTrue(pd.isna(data.loc[7, 'Date']))
        worksheet.get_values_batch.assert_called_once_with(['B1:C9', 'K1:K9'])
        client.open_by_key.return_value.worksheet_by_title.assert_called_once_with('База Клиентов')

    def test_forms_archive_migration_tail_edits_and_recovery(self):
        import pandas as pd
        from contextlib import closing

        client = Mock()
        worksheet = client.open_by_key.return_value.worksheet_by_title.return_value
        worksheet.rows = 20
        pairs = [['ID', 'Клуб'], ['', 'А'], ['7', 'Б'], ['7', 'В']]
        dates = [['Дата'], ['01.01.2020'], ['02.01.2025'], ['03.01.2026']]
        with (
            tempfile.TemporaryDirectory() as directory,
            patch.object(self.kpi, 'pd', pd),
            patch.object(self.kpi, 'ANK_OVERLAP', 2),
            patch.object(self.kpi.pygsheets, 'authorize', return_value=client, create=True),
            patch.object(self.kpi.time, 'time', return_value=1800000000) as now,
            closing(sqlite3.connect(Path(directory) / 'forms.sqlite')) as db,
        ):
            path = Path(directory) / 'forms.sqlite'
            db.execute('CREATE TABLE anketi(ID INTEGER PRIMARY KEY, id_ank INTEGER, dt_ank DATE, club_ank TEXT)')
            db.execute("INSERT INTO anketi VALUES(1,7,'2026-01-03','В')")
            db.commit()
            worksheet.get_values_batch.return_value = [pairs, dates]
            self.kpi.read_ank_table(db_path=path)
            self.kpi.read_ank_table(db_path=path)
            self.assertEqual(worksheet.get_values_batch.call_count, 1)
            self.assertEqual(db.execute('SELECT COUNT(*) FROM anketi').fetchone()[0], 3)

            now.return_value += 61
            pairs[3][1] = 'Г'
            pairs.append(['', 'Д'])
            dates.append(['17/12/2026'])
            worksheet.get_values_batch.return_value = [pairs[2:], dates[2:]]
            self.kpi.read_ank_table(db_path=path)
            worksheet.get_values_batch.assert_called_with(['B3:C20', 'K3:K20'])
            query = 'SELECT club_ank FROM anketi ORDER BY sheet_row'
            expected = [('А',), ('Б',), ('Г',), ('Д',)]
            self.assertEqual(db.execute(query).fetchall(), expected)

            now.return_value += 61
            worksheet.get_values_batch.side_effect = TimeoutError
            with self.assertRaises(TimeoutError):
                self.kpi.read_ank_table(db_path=path)
            worksheet.get_values_batch.side_effect = None
            worksheet.get_values_batch.return_value = [[], []]
            with self.assertRaises(ValueError):
                self.kpi.read_ank_table(db_path=path)
            self.assertEqual(db.execute(query).fetchall(), expected)

            now.return_value += 7 * 86400
            dates[1] = ['02.02.2020']
            worksheet.get_values_batch.return_value = [pairs, dates]
            self.kpi.read_ank_table(db_path=path)
            worksheet.get_values_batch.assert_called_with(['B1:C20', 'K1:K20'])
            self.assertEqual(db.execute(query).fetchall(), expected)
            self.assertEqual(db.execute('SELECT min(date(dt_ank)) FROM anketi').fetchone()[0], '2020-02-02')

    def test_custom_goal_is_saved_locally_and_forwarded_independently(self):
        goal = {
            'hashtag': '#повторы', 'unit_label': 'шт.', 'integer_only': True,
        }
        message = self.message('#повторы 2 постоянные гости')
        with patch.object(
            self.kpi, '_save_local_custom_goal_event', return_value=(17, True),
        ) as local_save, patch.object(
            self.kpi, '_get_hashtag_rule', return_value={'hashtag': '#повторы'},
        ), patch.object(
            self.kpi, '_post_remote_hashtag',
            return_value=(self.kpi.KPI_REMOTE_SUCCESS, '', {'ok': True}, None),
        ) as remote_post, patch.object(
            self.kpi, '_record_custom_goal_remote_result',
        ) as record_remote:
            result = self.kpi.do_local_custom_goal_hashtag(
                goal, message, '2 постоянные гости', 0,
            )

        self.assertEqual(result[0], self.kpi.KPI_SUCCESS)
        local_save.assert_called_once()
        remote_post.assert_called_once_with(
            '#повторы', 'employee', '2', 'постоянные гости', unittest.mock.ANY,
        )
        record_remote.assert_called_once_with(17, {'ok': True}, None)

    def test_custom_goal_requires_number_and_comment(self):
        goal = {
            'hashtag': '#повторы', 'unit_label': 'шт.', 'integer_only': True,
        }
        result = self.kpi.do_local_custom_goal_hashtag(
            goal, self.message('#повторы 2'), '2', 0,
        )
        self.assertEqual(result[0], self.kpi.KPI_INVALID)

    def test_write_data_extends_sheet_before_clearing_unused_columns(self):
        events = []
        worksheet = unittest.mock.Mock(rows=607)
        worksheet.update_values.side_effect = lambda *args, **kwargs: events.append("update")
        spreadsheet = unittest.mock.Mock()
        spreadsheet.id = "spreadsheet-id"
        spreadsheet.worksheet_by_title.return_value = worksheet
        client = unittest.mock.Mock()
        client.open.return_value = spreadsheet
        client.sheet.values_batch_clear.side_effect = lambda *args, **kwargs: events.append("clear")
        rows = [(f"2026-07-{index:02d}", "@employee", "KPI", index) for index in range(1, 701)]

        with patch.object(self.kpi.pygsheets, "authorize", return_value=client, create=True):
            self.kpi.write_data(rows, "KPI OMG VR", "data")

        worksheet.update_values.assert_called_once_with(
            "A2", [list(row) for row in rows], extend=True
        )
        client.sheet.values_batch_clear.assert_called_once_with(
            "spreadsheet-id", ["'data'!E2:F701"]
        )
        self.assertEqual(events, ["update", "clear"])

    def test_write_data_clears_rows_left_after_shorter_export(self):
        worksheet = unittest.mock.Mock(rows=10000)
        spreadsheet = unittest.mock.Mock()
        spreadsheet.id = "spreadsheet-id"
        spreadsheet.worksheet_by_title.return_value = worksheet
        client = unittest.mock.Mock()
        client.open.return_value = spreadsheet
        rows = [("2026-07-27", "@employee", "Анкеты", None)]

        with patch.object(self.kpi.pygsheets, "authorize", return_value=client, create=True):
            self.kpi.write_data(rows, "KPI OMG VR", "data")

        worksheet.update_values.assert_called_once_with(
            "A2", [["2026-07-27", "@employee", "Анкеты", ""]], extend=True
        )
        client.sheet.values_batch_clear.assert_called_once_with(
            "spreadsheet-id",
            ["'data'!E2:F2", "'data'!A3:F10000"],
        )

    def test_write_data_rejects_ragged_rows_before_google_request(self):
        authorize = unittest.mock.Mock()

        with patch.object(self.kpi.pygsheets, "authorize", authorize, create=True):
            with self.assertRaisesRegex(ValueError, "non-rectangular"):
                self.kpi.write_data([[1, 2], [3]], "KPI OMG VR", "data")

        authorize.assert_not_called()

    def test_sheet_number_parses_currency_nonbreaking_space_and_percent(self):
        self.assertEqual(self.kpi._sheet_number("1\u00a0403,3 ₽"), 1403.3)
        self.assertEqual(self.kpi._sheet_number("47,8%", percent=True), 0.478)

    def test_router_is_case_insensitive_and_preserves_arguments(self):
        received = []

        def handler(message, args):
            received.append((message.text, args))
            return self.kpi.KPI_SUCCESS, "ok", ""

        with patch.object(self.kpi, "kpi_dict", {"#продление": handler}), \
                patch.object(
                    self.kpi,
                    "do_remote_hashtag",
                    return_value=(self.kpi.KPI_IGNORED, "", ""),
                ) as remote:
            result = self.kpi.hash_handle(self.message("#ПРОДЛЕНИЕ Татьяна 15:00-16:00"))

        self.assertEqual(result, (self.kpi.KPI_SUCCESS, "ok", ""))
        self.assertEqual(received, [("#ПРОДЛЕНИЕ Татьяна 15:00-16:00", "Татьяна 15:00-16:00")])
        remote.assert_called_once_with(
            "#продление",
            unittest.mock.ANY,
            "Татьяна 15:00-16:00",
        )

    def test_multiple_hashtags_are_processed_by_line_with_separate_indexes(self):
        with patch.object(self.kpi, "kpi_dict", {}), \
                patch.object(
                    self.kpi,
                    "do_remote_hashtag",
                    side_effect=[
                        (self.kpi.KPI_REMOTE_SUCCESS, "", ""),
                        (self.kpi.KPI_IGNORED, "", ""),
                    ],
                ) as remote:
            result = self.kpi.hash_handle(self.message(
                "#активация 500 вечерняя продажа\n"
                "#новый описание\n"
                "продолжение описания"
            ))

        self.assertEqual(result, (self.kpi.KPI_REMOTE_SUCCESS, "", ""))
        self.assertEqual(remote.call_args_list[0].args[0], "#активация")
        self.assertEqual(remote.call_args_list[0].args[2], "500 вечерняя продажа")
        self.assertNotIn("hashtag_index", remote.call_args_list[0].kwargs)
        self.assertEqual(remote.call_args_list[1].args[0], "#новый")
        self.assertEqual(
            remote.call_args_list[1].args[2],
            "описание\nпродолжение описания",
        )
        self.assertEqual(remote.call_args_list[1].kwargs["hashtag_index"], 1)

    def test_multiple_remote_hashtags_are_saved_as_separate_events(self):
        class Response:
            def __init__(self, payload):
                self.payload = payload

            def raise_for_status(self):
                return None

            def json(self):
                return self.payload

        real_connect = sqlite3.connect
        with tempfile.TemporaryDirectory() as temp_dir:
            db_path = str(Path(temp_dir) / "hashtags.sqlite")
            connect = lambda _path: real_connect(db_path)
            self.kpi._hashtag_rules_cache_until = 0
            self.kpi._hashtag_rules_cache = {}
            with patch.object(self.kpi, "kpi_dict", {}), \
                    patch.object(self.kpi.sqlite3, "connect", side_effect=connect), \
                    patch.object(
                        self.kpi.requests,
                        "get",
                        return_value=Response({
                            "ok": True,
                            "hashtags": [
                                {"hashtag": "#активация", "valueUnit": "rubles"},
                                {"hashtag": "#автосим", "valueUnit": "rubles"},
                            ],
                        }),
                    ), patch.object(
                        self.kpi.requests,
                        "post",
                        side_effect=[Response({"ok": True}), Response({"ok": True})],
                    ):
                result = self.kpi.hash_handle(self.message(
                    "#активация 500\n#автосим 250"
                ))

            connection = real_connect(db_path)
            rows = connection.execute(
                "SELECT hashtag, hashtag_index, status FROM hashtag_events ORDER BY hashtag_index"
            ).fetchall()
            connection.close()

        self.assertEqual(result[0], self.kpi.KPI_REMOTE_SUCCESS)
        self.assertEqual(rows, [
            ("#активация", 0, "applied"),
            ("#автосим", 1, "applied"),
        ])

    def test_invalid_local_hashtag_stops_batch_before_any_write(self):
        certificate = unittest.mock.Mock(
            return_value=(self.kpi.KPI_SUCCESS, "ok", "")
        )
        reviews = unittest.mock.Mock(
            return_value=(self.kpi.KPI_SUCCESS, "ok", "")
        )
        with patch.object(
            self.kpi,
            "kpi_dict",
            {"#серт": certificate, "#отзывы": reviews},
        ), patch.object(self.kpi, "do_remote_hashtag") as remote:
            result = self.kpi.hash_handle(self.message(
                "#серт 1234 1800\n#отзывы неверно"
            ))

        self.assertEqual(result[0], self.kpi.KPI_INVALID)
        certificate.assert_not_called()
        reviews.assert_not_called()
        remote.assert_not_called()

    def test_penalty_must_be_sent_as_a_separate_message(self):
        with patch.object(self.kpi, "do_remote_hashtag") as remote:
            result = self.kpi.hash_handle(self.message(
                "#активация 500\n#штраф @employee причина"
            ))

        self.assertEqual(result[0], self.kpi.KPI_INVALID)
        self.assertIn("отдельным сообщением", result[1])
        remote.assert_not_called()

    def test_bonus_accepts_site_numbering_and_fractional_amount(self):
        with patch.object(self.kpi, "Insert_bonus", create=True) as insert, \
                patch.object(self.kpi, "update_table", create=True):
            valid_cert = self.kpi.do_bonus("#серт", self.message(""), "1234 1800")
            valid_subscription = self.kpi.do_bonus("#абик", self.message(""), "1000 125,50")

        self.assertEqual(valid_cert[0], self.kpi.KPI_SUCCESS)
        self.assertEqual(valid_subscription[0], self.kpi.KPI_SUCCESS)
        self.assertEqual(insert.call_args_list[0].args[1], "1234")
        self.assertEqual(insert.call_args_list[0].args[4], 1800)
        self.assertEqual(insert.call_args_list[1].args[4], 125.5)

    def test_invalid_local_hashtag_is_not_sent_to_omg_shift(self):
        handler = unittest.mock.Mock(
            return_value=(self.kpi.KPI_INVALID, "bad", "")
        )
        with patch.object(self.kpi, "kpi_dict", {"#серт": handler}), \
                patch.object(self.kpi, "do_remote_hashtag") as remote:
            result = self.kpi.hash_handle(self.message("#серт неверно"))

        self.assertEqual(result[0], self.kpi.KPI_INVALID)
        remote.assert_not_called()

    def test_penalty_is_never_sent_to_omg_shift(self):
        handler = unittest.mock.Mock(
            return_value=(self.kpi.KPI_SUCCESS, "ok", "")
        )
        with patch.object(self.kpi, "kpi_dict", {"#штраф": handler}), \
                patch.object(self.kpi, "do_remote_hashtag") as remote:
            result = self.kpi.hash_handle(self.message("#штраф @user причина"))

        self.assertEqual(result[0], self.kpi.KPI_SUCCESS)
        remote.assert_not_called()

    def test_remote_failure_keeps_local_kpi_result_as_saved_error(self):
        handler = unittest.mock.Mock(
            return_value=(self.kpi.KPI_SUCCESS, "ok", "")
        )
        with patch.object(self.kpi, "kpi_dict", {"#серт": handler}), \
                patch.object(
                    self.kpi,
                    "do_remote_hashtag",
                    return_value=(self.kpi.KPI_ERROR, "OMG недоступен", ""),
                ):
            result = self.kpi.hash_handle(self.message("#серт 1234 1800"))

        self.assertEqual(result[0], self.kpi.KPI_SAVED_ERROR)
        self.assertIn("OMG недоступен", result[1])

    def test_certificate_is_saved_locally_and_sent_to_omg_shift(self):
        class Response:
            def __init__(self, payload):
                self.payload = payload

            def raise_for_status(self):
                return None

            def json(self):
                return self.payload

        real_connect = sqlite3.connect
        with tempfile.TemporaryDirectory() as temp_dir:
            db_path = str(Path(temp_dir) / "hashtags.sqlite")
            connect = lambda _path: real_connect(db_path)
            self.kpi._hashtag_rules_cache_until = 0
            get = unittest.mock.Mock(return_value=Response({
                "ok": True,
                "hashtags": [{
                    "hashtag": "#серт",
                    "type": "reported_percent",
                    "valueUnit": "percent_base",
                    "percent": 10,
                }],
            }))
            post = unittest.mock.Mock(return_value=Response({"ok": True}))

            with patch.object(self.kpi.sqlite3, "connect", side_effect=connect), \
                    patch.object(self.kpi.requests, "get", get), \
                    patch.object(self.kpi.requests, "post", post), \
                    patch.object(self.kpi, "Insert_bonus", create=True) as insert, \
                    patch.object(self.kpi, "update_table", create=True):
                result = self.kpi.hash_handle(
                    self.message("#серт 1234 1800")
                )

            self.assertEqual(result[0], self.kpi.KPI_SUCCESS)
            insert.assert_called_once_with(
                "sert",
                "1234",
                unittest.mock.ANY,
                "@employee",
                1800,
            )
            get.assert_called_once()
            post.assert_called_once()
            self.assertEqual(
                post.call_args.kwargs["json"],
                {
                    "telegram": "@employee",
                    "hashtag": "#серт",
                    "value": "1234",
                    "comment": "1800",
                    "date": unittest.mock.ANY,
                },
            )
            connection = real_connect(db_path)
            event = connection.execute(
                """SELECT hashtag, value, value_unit, comment, status
                   FROM hashtag_events"""
            ).fetchone()
            connection.close()
            self.assertEqual(
                event,
                ("#серт", 1234, "percent_base", "1800", "applied"),
            )

    def test_remote_hashtag_uses_generic_api_and_saves_applied_event(self):
        class Response:
            def __init__(self, payload):
                self.payload = payload

            def raise_for_status(self):
                return None

            def json(self):
                return self.payload

        real_connect = sqlite3.connect
        with tempfile.TemporaryDirectory() as temp_dir:
            db_path = str(Path(temp_dir) / "hashtags.sqlite")
            connect = lambda _path: real_connect(db_path)
            self.kpi._hashtag_rules_cache_until = 0
            get = unittest.mock.Mock(return_value=Response({
                "ok": True,
                "hashtags": [{
                    "hashtag": "#активация",
                    "type": "message_bonus",
                    "valueUnit": "rubles",
                }],
            }))
            post = unittest.mock.Mock(return_value=Response({"ok": True}))

            with patch.object(self.kpi.sqlite3, "connect", side_effect=connect), \
                    patch.object(self.kpi.requests, "get", get), \
                    patch.object(self.kpi.requests, "post", post):
                result = self.kpi.hash_handle(
                    self.message("#активация 125,50 вечерняя продажа")
                )

            self.assertEqual(result[0], self.kpi.KPI_REMOTE_SUCCESS)
            payload = post.call_args.kwargs["json"]
            self.assertEqual(payload["hashtag"], "#активация")
            self.assertEqual(payload["value"], "125.50")
            self.assertEqual(payload["comment"], "вечерняя продажа")
            connection = real_connect(db_path)
            row = connection.execute(
                """SELECT telegram, hashtag, value, value_unit, comment, status
                   FROM hashtag_events"""
            ).fetchone()
            connection.close()
            self.assertEqual(
                row,
                ("@employee", "#активация", 125.5, "rubles", "вечерняя продажа", "applied"),
            )

    def test_local_hashtag_ignores_unconfigured_remote_http_error(self):
        class Response:
            def __init__(self, payload, status_code=200):
                self.payload = payload
                self.status_code = status_code

            def raise_for_status(self):
                if self.status_code >= 400:
                    raise RuntimeError(f"HTTP {self.status_code}")

            def json(self):
                return self.payload

        real_connect = sqlite3.connect
        with tempfile.TemporaryDirectory() as temp_dir:
            db_path = str(Path(temp_dir) / "hashtags.sqlite")
            connect = lambda _path: real_connect(db_path)
            self.kpi._hashtag_rules_cache_until = 0

            local_handler = unittest.mock.Mock(
                return_value=(self.kpi.KPI_SUCCESS, "Локально сохранено", "")
            )
            with patch.object(self.kpi, "kpi_dict", {"#отзывы": local_handler}), \
                    patch.object(self.kpi.sqlite3, "connect", side_effect=connect), \
                    patch.object(
                        self.kpi.requests,
                        "get",
                        return_value=Response({"ok": True, "hashtags": []}),
                    ), \
                    patch.object(
                        self.kpi.requests,
                        "post",
                        return_value=Response({
                            "ok": False,
                            "error": "hashtag_not_configured",
                        }, status_code=404),
                    ):
                result = self.kpi.hash_handle(self.message("#отзывы 1 каш гугл"))

            self.assertEqual(
                result,
                (self.kpi.KPI_SUCCESS, "Локально сохранено", ""),
            )
            local_handler.assert_called_once()
            connection = real_connect(db_path)
            hashtag, status = connection.execute(
                "SELECT hashtag, status FROM hashtag_events"
            ).fetchone()
            connection.close()
            self.assertEqual(hashtag, "#отзывы")
            self.assertEqual(status, "ignored")

    def test_birthday_uses_fixed_amount_from_omg_shift_rule(self):
        response = SimpleNamespace(
            raise_for_status=lambda: None,
            json=lambda: {"ok": True},
        )
        real_connect = sqlite3.connect
        with tempfile.TemporaryDirectory() as temp_dir:
            db_path = str(Path(temp_dir) / "hashtags.sqlite")
            connect = lambda _path: real_connect(db_path)
            with patch.object(self.kpi.sqlite3, "connect", side_effect=connect), \
                    patch.object(
                        self.kpi,
                        "_get_hashtag_rule",
                        return_value={
                            "hashtag": "#др",
                            "type": "fixed_bonus",
                            "valueUnit": "rubles",
                            "amount": 650,
                        },
                    ), \
                    patch.object(self.kpi.requests, "post", return_value=response) as post:
                result = self.kpi.hash_handle(self.message("#др Анна"))

            self.assertEqual(result[0], self.kpi.KPI_REMOTE_SUCCESS)
            self.assertEqual(post.call_args.kwargs["json"]["value"], "")
            connection = real_connect(db_path)
            event = connection.execute(
                "SELECT value, value_unit, comment, status FROM hashtag_events"
            ).fetchone()
            connection.close()
            self.assertEqual(event, (650, "rubles", "Анна", "applied"))

    def test_legacy_hashtag_migration_is_idempotent_and_preserves_statuses(self):
        real_connect = sqlite3.connect
        with tempfile.TemporaryDirectory() as temp_dir:
            db_path = str(Path(temp_dir) / "hashtags.sqlite")
            connection = real_connect(db_path)
            connection.executescript(
                """
                CREATE TABLE double (
                    ID INTEGER PRIMARY KEY, who TEXT, d_rep DATE,
                    amount REAL, desc TEXT
                );
                CREATE TABLE autosim (
                    ID INTEGER PRIMARY KEY, who TEXT, d_rep DATE, amount REAL
                );
                CREATE TABLE activation (
                    ID INTEGER PRIMARY KEY, who TEXT, d_rep DATE, amount REAL
                );
                CREATE TABLE birthday (
                    ID INTEGER PRIMARY KEY, dt_rep DATE, who TEXT,
                    club TEXT, desc TEXT, status TEXT
                );
                INSERT INTO double VALUES
                    (1, '@employee', '2026-07-20', 1.5, 'вечер');
                INSERT INTO autosim VALUES
                    (1, '@employee', '2026-07-20', 50);
                INSERT INTO birthday VALUES
                    (1, '2026-07-20', '@employee', 'Марьино', '', 'Одобрено'),
                    (2, '2026-07-21', '@employee', 'Марьино', '', 'На проверке'),
                    (3, '2026-07-22', '@employee', 'Марьино', '', 'Отклонено');
                """
            )
            connection.commit()
            connection.close()
            connect = lambda _path: real_connect(db_path)

            with patch.object(self.kpi.sqlite3, "connect", side_effect=connect):
                self.kpi.initialize_hashtag_events()
                self.kpi.initialize_hashtag_events()

            connection = real_connect(db_path)
            rows = connection.execute(
                """SELECT hashtag, status, COUNT(*)
                   FROM hashtag_events
                   GROUP BY hashtag, status
                   ORDER BY hashtag, status"""
            ).fetchall()
            connection.close()

            self.assertEqual(
                rows,
                [
                    ("#автосим", "applied", 1),
                    ("#двойная", "applied", 1),
                    ("#др", "applied", 1),
                    ("#др", "pending", 1),
                    ("#др", "rejected", 1),
                ],
            )

    def test_shift_sync_does_not_open_database_when_api_fetch_fails(self):
        timestamp = SimpleNamespace(now=lambda tz=None: datetime(2026, 7, 21))
        with patch.object(self.kpi.pd, "Timestamp", timestamp, create=True), \
                patch.object(self.kpi.pd, "DateOffset", side_effect=lambda days: timedelta(days=days), create=True), \
                patch.object(self.kpi, "fetch_omg_shift_rows", side_effect=RuntimeError("API unavailable")), \
                patch.object(self.kpi.sqlite3, "connect") as connect:
            with self.assertRaises(RuntimeError):
                self.kpi.read_shifts()

        connect.assert_not_called()

    def test_shift_sync_preserves_history_from_other_sources(self):
        timestamp = SimpleNamespace(now=lambda tz=None: datetime(2026, 7, 21))
        real_connect = sqlite3.connect
        with tempfile.TemporaryDirectory() as temp_dir:
            db_path = Path(temp_dir) / "test.sql"
            conn = real_connect(db_path)
            conn.execute(
                "CREATE TABLE shifts (shift_second_name TEXT, shift_first_name TEXT, "
                "dt_shift TEXT, club TEXT, dur REAL, source TEXT, shift_login TEXT)"
            )
            conn.executemany(
                "INSERT INTO shifts VALUES (?, ?, ?, ?, ?, ?, ?)",
                [
                    ("Старый", "Сотрудник", "2026-07-01", "Клуб", 6.0, "omg_shift", "@old"),
                    ("Архив", "Shifton", "2026-07-18", "Клуб", 6.0, "legacy_shifton", "@archive"),
                    ("Без", "Источника", "2026-07-20", "Клуб", 6.0, None, "@unknown"),
                    ("Устаревшая", "Смена", "2026-07-20", "Клуб", 6.0, "omg_shift", "@stale"),
                ],
            )
            conn.commit()
            conn.close()

            fresh_rows = [[
                "Новая", "Смена", "2026-07-20", "Клуб", 7.0, "@new",
                "09:00", "16:00",
            ]]
            with patch.object(self.kpi.pd, "Timestamp", timestamp, create=True), \
                    patch.object(self.kpi.pd, "DateOffset", side_effect=lambda days: timedelta(days=days), create=True), \
                    patch.object(self.kpi.pd, "DataFrame", side_effect=lambda rows, columns: rows, create=True), \
                    patch.object(self.kpi, "fetch_omg_shift_rows", return_value=fresh_rows), \
                    patch.object(self.kpi.sqlite3, "connect", side_effect=lambda _path: real_connect(db_path)):
                self.kpi.read_shifts()

            conn = real_connect(db_path)
            rows = conn.execute(
                "SELECT shift_second_name, date(dt_shift), source, shift_start, shift_end "
                "FROM shifts ORDER BY dt_shift, source"
            ).fetchall()
            conn.close()
            self.assertEqual(rows, [
                ("Старый", "2026-07-01", "omg_shift", None, None),
                ("Архив", "2026-07-18", "legacy_shifton", None, None),
                ("Без", "2026-07-20", None, None, None),
                ("Новая", "2026-07-20", "omg_shift", "09:00", "16:00"),
            ])

    def test_omg_shift_duplicate_payload_rows_are_ignored(self):
        shift = {"employee": "Иванов Иван", "start": "09:00", "end": "15:00"}
        rasp = types.ModuleType('rasp')
        rasp.fetch_schedule_range_from_api = unittest.mock.Mock(return_value={
            "ok": True,
            "days": [
                {
                    "date": f"2026-07-{day:02d}",
                    "locations": [{
                        "title": "Марьино",
                        "shifts": [shift, shift.copy()],
                    }],
                }
                for day in range(14, 29)
            ],
        })
        with patch.object(self.kpi.pd, "DateOffset", side_effect=lambda days: timedelta(days=days), create=True), \
                patch.dict(sys.modules, {'rasp': rasp}):
            rows = self.kpi.fetch_omg_shift_rows(datetime(2026, 7, 14))

        self.assertEqual(len(rows), 15)
        self.assertTrue(all(row[4] == 6.0 for row in rows))
        self.assertTrue(all(row[6:8] == ['09:00', '15:00'] for row in rows))
        rasp.fetch_schedule_range_from_api.assert_called_once_with(
            '2026-07-14', '2026-07-28'
        )

    def test_legacy_sheet_controls_import_penalties_and_current_stream(self):
        class Worksheet:
            def __init__(self, title, values):
                self.title = title
                self.values = values

            def get_values(self, **_kwargs):
                return self.values

        employees = Worksheet(
            "employees",
            [["Алиса", "@alice"], ["-", "-"]],
        )
        main_rows = [["", "", "2026-07-01"]] + [[] for _ in range(6)]
        main_rows.append(["", "Алиса"] + [""] * 16 + ["TRUE"])
        main = Worksheet("main", main_rows)
        penalties = Worksheet(
            "Штрафы 08.10.2025",
            [
                ["Сотрудник", "Опоздание", "Форма", "", "", ""],
                ["Ник", "", "", "", "", ""],
                ["Алиса", "2", "1", "", "", ""],
                ["Бывший", "1", "", "", "", ""],
                ["", "1", "", "", "", ""],
            ],
        )

        class Spreadsheet:
            def worksheet_by_title(self, title):
                return {
                    "Сотрудники": employees,
                    "Главный": main,
                }[title]

            def worksheets(self):
                return [main, penalties]

        imported = []
        streams = []
        with patch.object(self.kpi, "initialize_kpi_calculation_schema"), \
                patch.object(
                    self.kpi,
                    "_legacy_nickname_logins",
                    return_value={"Бывший": "@former"},
                ), \
                patch.object(
                    self.kpi,
                    "import_sheet_penalty",
                    side_effect=lambda *args: imported.append(args) or True,
                ), \
                patch.object(
                    self.kpi,
                    "set_monthly_stream",
                    side_effect=lambda *args, **kwargs: streams.append((args, kwargs)),
                ):
            result = self.kpi.import_legacy_kpi_sheet_controls(Spreadsheet())

        self.assertEqual(result["penalties"], 4)
        self.assertEqual(len(result["unmatched"]), 0)
        self.assertEqual(
            [item[2] for item in imported],
            ["Опоздание", "Опоздание", "Форма", "Опоздание"],
        )
        self.assertEqual(len(streams), 1)
        self.assertEqual(streams[0][0][:3], ("@alice", "2026-07-01", True))


if __name__ == "__main__":
    unittest.main()
