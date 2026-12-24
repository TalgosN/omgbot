import sqlite3
import tempfile
import unittest
from datetime import date
from pathlib import Path
from unittest.mock import patch

import year_review


class YearReviewTest(unittest.TestCase):
    def test_includes_open_months_without_closing_them(self):
        db = sqlite3.connect(':memory:')
        self.addCleanup(db.close)
        db.execute('CREATE TABLE kpi_month_status(period_month, is_closed, snapshot_json)')
        db.executemany('INSERT INTO kpi_month_status VALUES (?, ?, ?)', [
            ('2026-01-01', 1, '{"employees":[{"login":"saved"}]}'),
            ('2026-02-01', 0, '{"employees":[{"login":"obsolete"}]}'),
        ])
        cutoff = date(2026, 12, 24)
        db.execute('PRAGMA query_only=ON')
        with patch.object(year_review, 'calculate_monthly_kpi', return_value=[]) as calculate:
            results = list(year_review.monthly_results(db, 'copy.sqlite', cutoff))
        self.assertEqual(len(results), 12)
        self.assertEqual(results[0][1], [{'login': 'saved'}])
        self.assertEqual(results[1][1], [])
        self.assertEqual(calculate.call_count, 11)
        self.assertEqual(calculate.call_args_list[0].kwargs['period_end'], date(2026, 2, 28))
        self.assertEqual(calculate.call_args.kwargs['period_end'], cutoff)

    def test_refresh_failure_preserves_previous_snapshot(self):
        with tempfile.TemporaryDirectory() as folder:
            output = Path(folder) / 'snapshot.json'
            output.write_text('{"previous":true}', encoding='utf-8')
            with patch.object(year_review, 'read_forms', side_effect=TimeoutError):
                with self.assertRaises(TimeoutError):
                    year_review.refresh(output)
            self.assertEqual(output.read_text(encoding='utf-8'), '{"previous":true}')

    def test_personal_awards_do_not_require_team_win(self):
        employees = {'first': {'reviews': 50}, 'second': {'reviews': 1}, 'empty': {}}
        year_review.nominate(employees)
        self.assertEqual(employees['second']['award']['result'], '1 отзыв')
        self.assertEqual(employees['empty']['award']['title'], 'Секретный персонаж')
