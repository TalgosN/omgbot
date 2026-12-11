import sqlite3
import tempfile
import unittest
from datetime import date, datetime
from pathlib import Path
from unittest.mock import Mock, patch

import bronix


def booking_row(
    booking_id='booking_42',
    *,
    number='12345',
    start='2026-09-12T12:00:00+03:00',
    end='2026-09-12T13:00:00+03:00',
    status='confirmed',
    active=True,
    club='Марьино',
    booking_format='Классический VR',
    is_event=False,
    participants=5,
    paid='0.00',
):
    return {
        'id': booking_id,
        'number': number,
        'startAt': start,
        'endAt': end,
        'status': status,
        'active': active,
        'club': club,
        'format': booking_format,
        'isEvent': is_event,
        'participants': participants,
        'paidAmount': paid,
        'adminUrl': f'https://bronix.test/bookings/{booking_id}',
    }


class BronixTest(unittest.TestCase):
    def test_period_covers_current_sunday_and_two_following_weekends(self):
        self.assertEqual(
            bronix.notification_period(date(2026, 9, 8)),
            (date(2026, 9, 8), date(2026, 9, 27)),
        )

    def test_canonical_booking_contains_every_operational_field(self):
        result = bronix._canonical_booking(booking_row(
            booking_id='booking_31923',
            paid='2400.00',
            is_event=True,
            booking_format='Мероприятие',
        ))

        self.assertEqual(result['id'], 'booking_31923')
        self.assertEqual(result['reservation_at'], '2026-09-12T12:00:00+03:00')
        self.assertEqual(result['reservation_end_at'], '2026-09-12T13:00:00+03:00')
        self.assertEqual(result['club'], 'Марьино')
        self.assertEqual(result['paid'], 2400.0)
        self.assertEqual(result['is_event'], 1)
        self.assertEqual(result['url'], result['admin_url'])

    def test_canonical_booking_rejects_missing_or_naive_dates(self):
        row = booking_row()
        del row['paidAmount']
        with self.assertRaisesRegex(RuntimeError, 'paidAmount'):
            bronix._canonical_booking(row)
        with self.assertRaisesRegex(RuntimeError, 'часовой пояс'):
            bronix._canonical_booking(booking_row(
                start='2026-09-12T12:00:00',
            ))
        with self.assertRaisesRegex(RuntimeError, 'paidAmount'):
            bronix._canonical_booking(booking_row(paid='not-a-number'))
        with self.assertRaisesRegex(RuntimeError, 'дробное количество'):
            bronix._canonical_booking(booking_row(participants=1.5))

    def test_midnight_end_keeps_booking_on_start_day_and_preserves_duration(self):
        result = bronix._canonical_booking(booking_row(
            'booking_33298', number='33298',
            start='2026-11-01T23:00:00+03:00', end='2026-11-01T24:00:00+03:00',
        ))
        self.assertEqual(result['date'], date(2026, 11, 1))
        self.assertEqual(result['reservation_end_at'], '2026-11-02T00:00:00+03:00')
        self.assertEqual(
            (datetime.fromisoformat(result['reservation_end_at'])
             - datetime.fromisoformat(result['reservation_at'])).total_seconds(), 3600,
        )

    def test_midnight_normalization_handles_calendar_boundaries_and_timezones(self):
        for raw, expected in (
            ('2026-10-31T24:00:00+03:00', '2026-11-01T00:00:00+03:00'),
            ('2026-12-31T24:00:00+03:00', '2027-01-01T00:00:00+03:00'),
            ('2028-02-29T24:00:00+03:00', '2028-03-01T00:00:00+03:00'),
            ('2026-11-01T24:00:00Z', '2026-11-02T03:00:00+03:00'),
            ('2026-11-01T24:00:00+05:00', '2026-11-01T22:00:00+03:00'),
            ('2026-11-01T24:00:00.000+03:00', '2026-11-02T00:00:00+03:00'),
            ('2026-11-01T24:00+03:00', '2026-11-02T00:00:00+03:00'),
        ):
            with self.subTest(raw=raw):
                self.assertEqual(bronix._parse_datetime(raw, 'endAt').isoformat(), expected)

    def test_midnight_does_not_accept_invalid_time_date_or_missing_timezone(self):
        for raw in (
            '2026-11-01T24:30:00+03:00', '2026-11-01T24:00:01+03:00',
            '2026-11-01T24:00:00.000001+03:00', '2026-11-01T25:00:00+03:00',
            '2026-02-30T24:00:00+03:00', '9999-12-31T24:00:00+03:00',
        ):
            with self.subTest(raw=raw), self.assertRaisesRegex(RuntimeError, 'endAt'):
                bronix._parse_datetime(raw, 'endAt')
        with self.assertRaisesRegex(RuntimeError, 'часовой пояс'):
            bronix._parse_datetime('2026-11-01T24:00:00', 'endAt')

    def test_sync_persists_midnight_booking_without_changing_reservation_day(self):
        with tempfile.TemporaryDirectory() as directory:
            db_path = str(Path(directory) / 'bookings.sqlite')
            row = booking_row(
                'booking_33298', number='33298',
                start='2026-11-01T23:00:00+03:00', end='2026-11-01T24:00:00+03:00',
            )
            with patch.object(bronix, 'fetch_bookings_range', return_value=[row]):
                result = bronix.sync_bronix_bookings(
                    today=date(2026, 10, 29), db_path=db_path, mode='live',
                )
            bookings = bronix.load_bookings(date(2026, 11, 1), date(2026, 11, 1), db_path)
        self.assertEqual(result['inserted'], 1)
        self.assertEqual(len(bookings), 1)
        self.assertEqual(bookings[0]['number'], '33298')
        self.assertEqual(bookings[0]['reservation_end_at'], '2026-11-02T00:00:00+03:00')

    def test_fetch_page_uses_bearer_token_and_cursor(self):
        response = Mock()
        response.status_code = 200
        response.json.return_value = {
            'ok': True,
            'bookings': [booking_row()],
            'nextCursor': 'next-page',
        }
        with patch.object(bronix.requests, 'get', return_value=response) as get, \
                patch.object(bronix, 'BRONIX_BOT_API_TOKEN', 'secret'), \
                patch.object(bronix, 'BRONIX_BOT_API_URL', 'https://bronix.test/api'):
            rows, cursor = bronix._fetch_page(
                date(2026, 9, 1),
                date(2026, 9, 8),
                'current-page',
            )

        self.assertEqual(len(rows), 1)
        self.assertEqual(cursor, 'next-page')
        self.assertEqual(get.call_args.kwargs['params']['cursor'], 'current-page')
        self.assertEqual(
            get.call_args.kwargs['headers']['Authorization'],
            'Bearer secret',
        )

    def test_range_fetch_follows_pagination_and_splits_large_period(self):
        calls = []

        def fetch(day_from, day_to, cursor=None):
            calls.append((day_from, day_to, cursor))
            if cursor is None:
                return [booking_row(f'{day_from}-one')], 'next'
            return [booking_row(f'{day_from}-two')], None

        with patch.object(bronix, '_fetch_page', side_effect=fetch), \
                patch.object(bronix, 'BRONIX_BOT_API_TOKEN', 'secret'):
            rows = bronix.fetch_bookings_range(
                date(2025, 1, 1),
                date(2026, 2, 6),
            )

        self.assertEqual(len(rows), 4)
        self.assertEqual(calls[0][0], date(2025, 1, 1))
        self.assertEqual(calls[0][1], date(2026, 2, 5))
        self.assertEqual(calls[2][0], date(2026, 2, 6))

    def test_repeated_cursor_is_rejected(self):
        with patch.object(
            bronix,
            '_fetch_page',
            return_value=([booking_row()], 'same'),
        ), patch.object(bronix, 'BRONIX_BOT_API_TOKEN', 'secret'):
            with self.assertRaisesRegex(RuntimeError, 'зациклила'):
                bronix.fetch_bookings_range(
                    date(2026, 9, 1),
                    date(2026, 9, 1),
                )

    def test_store_updates_booking_and_records_history(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            db_path = str(Path(temp_dir) / 'bookings.sqlite')
            original = bronix._canonical_booking(booking_row())
            changed = bronix._canonical_booking(booking_row(
                paid='2400.00',
            ))
            first = bronix._store_bookings(
                [original], date(2026, 9, 12), date(2026, 9, 12),
                True, db_path, sync_kind='full',
            )
            second = bronix._store_bookings(
                [changed], date(2026, 9, 12), date(2026, 9, 12),
                False, db_path, sync_kind='live',
            )
            conn = sqlite3.connect(db_path)
            paid = conn.execute(
                'SELECT paid FROM booking_orders WHERE booking_id=?',
                ('booking_42',),
            ).fetchone()[0]
            history = conn.execute(
                '''SELECT old_value, new_value FROM booking_order_history
                   WHERE booking_id=? AND field='paid' ''',
                ('booking_42',),
            ).fetchone()
            conn.close()

        self.assertEqual(first['inserted'], 1)
        self.assertEqual(second['updated'], 1)
        self.assertEqual(paid, 2400.0)
        self.assertEqual(history, ('0', '2400'))

    def test_initial_bronix_backfill_deactivates_legacy_rows(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            db_path = str(Path(temp_dir) / 'bookings.sqlite')
            bronix.initialize_booking_schema(db_path)
            conn = sqlite3.connect(db_path)
            conn.execute(
                '''INSERT INTO booking_orders (
                       booking_id, booking_number, reservation_at,
                       reservation_end_at, status, active, club,
                       booking_format, is_event, participants, paid,
                       admin_url, source, source_present
                   ) VALUES ('legacy:1', '1', '2026-09-12T10:00:00',
                       '2026-09-12T11:00:00', 'Ожидается', 1, 'Марьино',
                       'Классический VR', 0, 5, 0, 'https://old.test',
                       'legacy', 1)'''
            )
            conn.commit()
            conn.close()
            bronix._store_bookings(
                [bronix._canonical_booking(booking_row())],
                date(2026, 9, 12), date(2026, 9, 12), True, db_path,
                sync_kind='full',
            )
            conn = sqlite3.connect(db_path)
            legacy = conn.execute(
                "SELECT active, source_present FROM booking_orders WHERE source='legacy'"
            ).fetchone()
            conn.close()
        self.assertEqual(legacy, (0, 0))

    def test_missing_booking_is_marked_without_deletion(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            db_path = str(Path(temp_dir) / 'bookings.sqlite')
            booking = bronix._canonical_booking(booking_row())
            bronix._store_bookings(
                [booking], date(2026, 9, 12), date(2026, 9, 12),
                True, db_path, sync_kind='full',
            )
            result = bronix._store_bookings(
                [], date(2026, 9, 12), date(2026, 9, 12),
                False, db_path, sync_kind='live',
            )
            conn = sqlite3.connect(db_path)
            state = conn.execute(
                'SELECT active, source_present FROM booking_orders'
            ).fetchone()
            conn.close()
        self.assertEqual(result['missing'], 1)
        self.assertEqual(state, (0, 0))

    def test_suspiciously_incomplete_snapshot_is_rejected(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            db_path = str(Path(temp_dir) / 'bookings.sqlite')
            bookings = [
                bronix._canonical_booking(booking_row(f'booking_{index}'))
                for index in range(10)
            ]
            bronix._store_bookings(
                bookings, date(2026, 9, 12), date(2026, 9, 12),
                True, db_path, sync_kind='full',
            )
            with self.assertRaisesRegex(RuntimeError, 'неполный снимок'):
                bronix._store_bookings(
                    [], date(2026, 9, 12), date(2026, 9, 12),
                    False, db_path, sync_kind='live',
                )

    def test_unpaid_weekend_filter_uses_active_event_and_participants(self):
        rows = [
            bronix._canonical_booking(booking_row('large', participants=5)),
            bronix._canonical_booking(booking_row(
                'event', participants=1, is_event=True,
                booking_format='Мероприятие',
            )),
            bronix._canonical_booking(booking_row(
                'small', participants=4,
            )),
            bronix._canonical_booking(booking_row('paid', paid='1.00')),
            bronix._canonical_booking(booking_row(
                'cancelled', status='cancelled', active=False,
            )),
        ]
        result = bronix.unpaid_weekend_bookings(
            rows, date(2026, 9, 12), date(2026, 9, 13),
        )
        self.assertEqual([row['id'] for row in result], ['event', 'large'])

    def test_empty_club_scope_does_not_expose_other_clubs(self):
        booking = bronix._canonical_booking(booking_row())
        with patch.object(bronix, 'load_bookings', return_value=[booking]):
            result = bronix.active_bookings_for_day(
                date(2026, 9, 12), clubs=[],
            )
        self.assertEqual(result, [])

    def test_upcoming_unpaid_excludes_past_paid_and_cancelled(self):
        now = bronix.MOSCOW.localize(datetime(2026, 9, 12, 12, 0))
        rows = [
            bronix._canonical_booking(booking_row(
                'future', start='2026-09-12T13:00:00+03:00',
                end='2026-09-12T14:00:00+03:00',
            )),
            bronix._canonical_booking(booking_row(
                'past', start='2026-09-12T10:00:00+03:00',
                end='2026-09-12T11:00:00+03:00',
            )),
            bronix._canonical_booking(booking_row('paid', paid='10.00')),
            bronix._canonical_booking(booking_row(
                'cancelled', active=False, status='cancelled',
            )),
        ]
        with patch.object(bronix, 'load_bookings', return_value=rows):
            result = bronix.upcoming_unpaid_bookings(now=now)
        self.assertEqual([row['id'] for row in result], ['future'])

    def test_notification_is_sent_to_callcenter_as_html(self):
        bot = Mock()
        booking = bronix._canonical_booking(booking_row('legacy:42', number='A&B'))
        with patch.object(bronix, 'booking_freshness', return_value={
            'stale': False, 'age_minutes': 1,
        }), patch.object(
            bronix, 'load_bookings', return_value=[booking],
        ), patch.dict(bronix.CHATS, {'callcenter': '-851937975'}):
            result = bronix.send_daily_notification(
                bot, today=date(2026, 9, 8),
            )
        self.assertEqual(result, 1)
        args, kwargs = bot.send_message.call_args
        self.assertEqual(args[0], '-851937975')
        self.assertIn('A&amp;B', args[1])
        self.assertEqual(kwargs['parse_mode'], 'HTML')

    def test_notification_uses_booking_ids_for_shared_order_number(self):
        bookings = [
            bronix._canonical_booking(booking_row(booking_id, number='341'))
            for booking_id in ('booking_35901', 'booking_35902')
        ]
        day = date(2026, 9, 12)
        report = bronix.format_notification(
            bronix.unpaid_weekend_bookings(bookings, day, day), day, day,
        )
        self.assertIn('href="https://bronix.test/bookings/booking_35901">заказ №35901</a>', report)
        self.assertIn('href="https://bronix.test/bookings/booking_35902">заказ №35902</a>', report)
        self.assertNotIn('заказ №341', report)

    def test_callcenter_refresh_updates_payment_beyond_live_range(self):
        today = date(2026, 12, 3)
        end = date(2026, 12, 20)
        raw = booking_row(
            'booking_35461', start='2026-12-12T10:00:00+03:00',
            end='2026-12-12T11:00:00+03:00', is_event=True, participants=4,
        )
        with tempfile.TemporaryDirectory() as temp_dir:
            db_path = str(Path(temp_dir) / 'bookings.sqlite')
            bronix._store_bookings(
                [bronix._canonical_booking(raw)], today, end, True,
                db_path, sync_kind='full',
            )
            with patch.object(bronix, 'fetch_bookings_range', return_value=[]) as fetch:
                bronix.sync_bronix_bookings(today=today, mode='live', db_path=db_path)
                fetch.assert_called_once_with(today, date(2026, 12, 10))
            self.assertTrue(bronix.booking_freshness(db_path=db_path, for_callcenter=True)['stale'])

            with patch.object(bronix, 'fetch_bookings_range', return_value=[
                dict(raw, paidAmount='3800.00'),
            ]) as fetch:
                bronix.sync_bronix_bookings(today=today, mode='callcenter', db_path=db_path)
                fetch.assert_called_once_with(today, end)

            self.assertFalse(bronix.booking_freshness(db_path=db_path, for_callcenter=True)['stale'])
            rows = bronix.load_bookings(today, end, db_path)
            self.assertEqual(rows[0]['paid'], 3800)
            self.assertEqual(bronix.unpaid_weekend_bookings(rows, today, end), [])

    def test_stale_data_prevents_callcenter_notification(self):
        bot = Mock()
        with patch.object(bronix, 'booking_freshness', return_value={
            'stale': True, 'age_minutes': 30,
        }), patch.dict(
            bronix.CHATS, {'callcenter': '-851937975', 'me': 'owner'},
        ):
            result = bronix.send_daily_notification(bot)
        self.assertIsNone(result)
        bot.send_message.assert_called_once()
        self.assertEqual(bot.send_message.call_args.args[0], 'owner')

    def test_test_command_uses_daily_notification(self):
        bot = Mock()
        message = Mock()
        message.chat.id = 123
        with patch.object(
            bronix, 'send_daily_notification', return_value=2,
        ) as notification, patch.dict(
            bronix.CHATS, {'callcenter': '-851937975'},
        ):
            result = bronix.send_test_notification(message, bot)
        self.assertEqual(result, 2)
        notification.assert_called_once_with(bot, refresh=True)
        bot.send_message.assert_called_once_with(
            123,
            '✅ Отчёт отправлен в чат Коллцентра. Броней: 2.',
        )


if __name__ == '__main__':
    unittest.main()
