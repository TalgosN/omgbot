import json
import unittest
from types import SimpleNamespace
from unittest.mock import Mock, patch

import finance


class FintabloDiagnosticsTest(unittest.TestCase):
    def test_vr_quest_and_event_additions_use_existing_categories(self):
        self.assertEqual(finance._fintablo_vr_category('VR-квест'), 'Квесты')
        self.assertEqual(
            finance._fintablo_vr_category(
                'Мероприятие · дополнение, дополнение, дополнение, дополнение',
            ),
            'Мероприятие',
        )
        self.assertIsNone(finance._fintablo_vr_category('Неизвестный VR · дополнение'))

    def test_unknown_vr_item_stops_before_any_transaction(self):
        receipt = {
            'Метод оплаты': 'Нал',
            'Тип': 'Приход',
            'Категория позиции': 'VR',
            'Позиция': 'Классический VR',
        }
        receipts = [receipt, dict(receipt, Позиция='Неизвестный VR')]
        message = SimpleNamespace(chat=SimpleNamespace(id=1))
        with patch.object(finance, '_fintablo_reference_items', return_value=[]), patch.object(
            finance, 'create_data', return_value=(receipts, '', ''),
        ), patch.object(
            finance.requests, 'request',
        ) as request, self.assertLogs(finance.__name__, level='WARNING'):
            with self.assertRaisesRegex(RuntimeError, r'1 позиций VR.*Неизвестный VR'):
                finance.nal_to_dt('start', 'end', message, Mock())

        request.assert_not_called()
        self.assertEqual(finance.ft_cat['Классический VR'], 'Классика')

    def test_cash_lounge_receipt_uses_existing_lounge_category(self):
        receipt = {
            'Метод оплаты': 'Нал',
            'Сумма платежа': 500,
            'Дата': '2026-11-15',
            'Время': '12:00',
            'Тип': 'Приход',
            'Категория позиции': 'VR',
            'Позиция': 'Lounge',
            'Место': 'Тестовый клуб',
        }
        directories = (
            [{'name': 'Нал Тестовый клуб', 'id': 1}],
            [{'name': 'Лаунж', 'id': 2}],
            [{'name': 'Тестовый клуб', 'id': 3}],
        )
        response = Mock()
        response.json.return_value = {'status': 200}
        with patch.object(
            finance, '_fintablo_reference_items', side_effect=directories,
        ), patch.object(
            finance, 'create_data', return_value=([receipt], '', ''),
        ), patch.object(
            finance.requests, 'request', return_value=response,
        ) as request, patch.object(finance, 'finance'):
            bot = Mock()
            finance.nal_to_dt('start', 'end', SimpleNamespace(chat=SimpleNamespace(id=1)), bot)

        request.assert_called_once()
        self.assertEqual(request.call_args.args[0], 'POST')
        self.assertEqual(request.call_args.kwargs['timeout'], 30)
        payload = json.loads(request.call_args.kwargs['data'])
        self.assertEqual(payload['categoryId'], 2)
        self.assertEqual(payload['description'], 'Лаунж')
        self.assertIn('0 из 1', bot.send_message.call_args_list[0].args[1])
        self.assertIn('Внесено операций: 1', bot.send_message.call_args.args[1])

    def test_api_error_reports_endpoint_and_redacts_key(self):
        response = Mock(status_code=429)
        response.json.return_value = {'message': 'Rate limit\nfor sample-key'}
        with patch.object(finance, 'FT_API_KEY', 'sample-key'), patch.object(
            finance.requests, 'request', return_value=response,
        ) as request, self.assertLogs(finance.__name__, level='WARNING') as logs:
            with self.assertRaisesRegex(RuntimeError, r'GET /v1/moneybag: HTTP 429'):
                finance._fintablo_reference_items('moneybag', params=finance.params_ft)

        self.assertEqual(request.call_args.kwargs['params'], finance.params_ft)
        self.assertEqual(request.call_args.kwargs['timeout'], 30)
        self.assertIn('Rate limit for [скрыто]', logs.output[0])
        self.assertNotIn('sample-key', logs.output[0])

    def test_missing_items_stops_upload_before_processing_receipts(self):
        success = Mock(status_code=200)
        success.json.return_value = {'items': []}
        failure = Mock(status_code=200)
        failure.json.return_value = {'status': 200}
        bot = Mock()
        message = SimpleNamespace(chat=SimpleNamespace(id=1))
        with patch.object(finance.requests, 'request', side_effect=[success, failure]) as request, patch.object(
            finance, 'require_role', return_value=True,
        ), patch.object(finance, 'create_data') as receipts, patch.object(
            finance, 'finance',
        ) as show_menu, self.assertLogs(finance.__name__, level='WARNING'):
            finance.execute_fin_operation(
                '💸 Внести приходы по наличке', 'start', 'end', message, bot,
            )

        self.assertEqual([call.args[0] for call in request.call_args_list], ['GET', 'GET'])
        receipts.assert_not_called()
        show_menu.assert_called_once_with(message, bot)
        self.assertIn('GET /v1/category: HTTP 200', bot.send_message.call_args.args[1])

    def test_timeout_and_invalid_json_are_distinguished(self):
        response = Mock(status_code=502)
        response.json.side_effect = ValueError
        cases = (
            (finance.requests.Timeout('timeout'), 'тайм-аут'),
            (response, 'HTTP 502, ответ не в формате JSON'),
        )
        for result, reason in cases:
            with self.subTest(reason=reason), patch.object(
                finance.requests, 'request', side_effect=[result],
            ), self.assertLogs(finance.__name__, level='WARNING'):
                with self.assertRaisesRegex(RuntimeError, f'GET /v1/direction: {reason}'):
                    finance._fintablo_reference_items('direction')
