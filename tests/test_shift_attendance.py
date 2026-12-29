import json
import sqlite3
import tempfile
import unittest
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

from flask import g

import kpi_web
import shift_attendance


class ShiftAttendanceTest(unittest.TestCase):
    def test_callcenter_opening_and_closing_skip_shift_attendance(self):
        run_id = 'callcenter-open-run'
        scenario = {'action': 'open', 'version': 'version', 'club': 'Коллцентр'}
        payload = {'run_id': run_id, 'action': 'open', 'version': 'version', 'begin': True}
        with (
            kpi_web.app.test_request_context(json=payload),
            patch.object(kpi_web, '_shift_report_run_scenario', return_value=scenario),
            patch.object(shift_attendance, 'enabled', return_value=True),
            patch.object(shift_attendance, 'begin') as begin,
            patch.object(shift_attendance, 'status') as status,
        ):
            response = kpi_web.api_shift_test_attendance.__wrapped__()
            self.assertEqual(response.json, {'status': 'disabled'})
            self.assertIsNone(kpi_web._require_shift_attendance(run_id, scenario))
            close = dict(scenario, action='close')
            self.assertIsNone(kpi_web._require_shift_attendance(run_id, close))
            with (
                kpi_web.app.test_request_context(json=dict(payload, action='close')),
                patch.object(kpi_web, '_shift_report_run_scenario', return_value=close),
            ):
                response = kpi_web.api_shift_test_attendance.__wrapped__()
                self.assertEqual(response.json, {'status': 'disabled'})
            begin.assert_not_called()
            status.assert_not_called()

    def test_pending_requires_matching_confirmation_before_report_can_continue(self):
        run_id = 'attendance-test-run'
        scenario = {
            'action': 'open', 'version': 'version', 'club': 'Марьино',
            'shift': {'shift_id': 's1', 'employee_id': 'e1', 'club_id': 'c1'},
        }
        response = {
            'status': 'pending', 'requestId': 'attendance-request-1',
            'shiftId': 's1', 'employeeId': 'e1', 'clubId': 'c1',
            'action': 'open', 'telegramUserId': 1001,
            'telegramUrl': 'https://t.me/OMGVR_Admin_Bot/shift?startapp=attendance-request-1',
        }
        payload = {'run_id': run_id, 'action': 'open', 'version': 'version',
                   'variant_index': 0, 'begin': True}
        with tempfile.TemporaryDirectory() as directory:
            db_path = str(Path(directory) / 'attendance.sqlite')
            with (
                patch.object(kpi_web, 'DB_PATH', db_path),
                patch.object(kpi_web, 'TELEGRAM_API_KEY', '6942615682:test'),
                patch.object(kpi_web, '_shift_report_test_scenario', return_value=scenario),
                patch.object(kpi_web, '_require_current_shift_report'),
                patch.object(shift_attendance, 'enabled', return_value=True),
                patch.object(shift_attendance, 'begin', return_value=response) as begin,
                patch.object(shift_attendance, 'status', side_effect=[
                    dict(response, status='confirmed', employeeId='other'),
                    dict(response, status='confirmed', markedAt='2026-12-21T09:00:00+03:00'),
                ]) as status,
            ):
                def check(data):
                    with kpi_web.app.test_request_context(json=data):
                        g.kpi_actual_user = {'chatid': '1001'}
                        return kpi_web.app.make_response(kpi_web.api_shift_test_attendance.__wrapped__())

                pending = check(payload)
                self.assertEqual(pending.json['telegramUrl'], response['telegramUrl'])
                begin.assert_called_once_with(1001, 's1', 'open', 6942615682)
                with kpi_web.app.test_request_context():
                    g.kpi_actual_user = {'chatid': '1001'}
                    with self.assertRaisesRegex(ValueError, 'подтвердите'):
                        kpi_web._require_shift_attendance(run_id, scenario)
                self.assertEqual(check(dict(payload, begin=False)).status_code, 502)
                self.assertEqual(check(dict(payload, begin=False)).json['status'], 'confirmed')
                self.assertEqual(check(dict(payload, begin=False)).json['status'], 'confirmed')
                self.assertEqual(status.call_count, 2)
                with kpi_web.app.test_request_context():
                    g.kpi_actual_user = {'chatid': '1001'}
                    self.assertEqual(
                        kpi_web._require_shift_attendance(run_id, scenario),
                        '2026-12-21 09:00:00',
                    )
                with closing(sqlite3.connect(db_path)) as db:
                    self.assertEqual(db.execute(
                        'SELECT confirmed_at FROM shift_webapp_attendance',
                    ).fetchone(), ('2026-12-21 09:00:00',))

    def test_shift_link_is_bound_to_the_request(self):
        with self.assertRaisesRegex(RuntimeError, 'ссылку'):
            shift_attendance.checked_url({
                'requestId': 'expected',
                'telegramUrl': 'https://t.me/OMGVR_Admin_Bot/shift?startapp=another',
            })

    def test_submit_cannot_finish_a_close_without_confirmation(self):
        run_id = 'attendance-close-run'
        scenario = {
            'action': 'close', 'version': 'version', 'club': 'Марьино',
            'shift': {'shift_id': 's1', 'employee_id': 'e1', 'club_id': 'c1'},
        }
        with tempfile.TemporaryDirectory() as directory:
            with (
                kpi_web.app.test_request_context(data={'report': json.dumps({
                    'action': 'close', 'variant_index': 0, 'run_id': run_id,
                })}),
                patch.object(kpi_web, 'DB_PATH', str(Path(directory) / 'attendance.sqlite')),
                patch.dict(kpi_web.CHATS, {'reports': '1', 'main_group': '2'}),
                patch.object(kpi_web, '_shift_report_run_scenario', return_value=scenario),
                patch.object(kpi_web, '_require_current_shift_report'),
                patch.object(kpi_web, '_complete_shift_report_run') as complete,
                patch.object(shift_attendance, 'enabled', return_value=True),
            ):
                g.kpi_actual_user = {'chatid': '1001'}
                g.kpi_preview = False
                with self.assertRaisesRegex(ValueError, 'начните закрытие заново'):
                    kpi_web.api_shift_test_submit.__wrapped__()
                complete.assert_not_called()

    def test_early_close_warns_before_creating_shift_request(self):
        scenario = {'action': 'close', 'version': 'version', 'club': 'Марьино'}
        payload = {'run_id': 'attendance-close-run', 'action': 'close',
                   'version': 'version', 'variant_index': 0, 'begin': True}
        with (
            kpi_web.app.test_request_context(json=payload),
            patch.object(kpi_web, '_shift_report_run_scenario', return_value=None),
            patch.object(kpi_web, '_shift_report_test_scenario', return_value=scenario),
            patch.object(kpi_web, '_require_current_shift_report'),
            patch.object(kpi_web, '_shift_report_test_club', return_value=('Марьино', {'schedule': {}})),
            patch.object(kpi_web, '_shift_report_is_early_close', return_value=True),
            patch.object(shift_attendance, 'enabled', return_value=True),
            patch.object(shift_attendance, 'begin') as begin,
        ):
            response = kpi_web.app.make_response(kpi_web.api_shift_test_attendance.__wrapped__())
            self.assertEqual(response.status_code, 409)
            self.assertEqual(response.json['code'], 'early_close_confirmation_required')
            begin.assert_not_called()
