import unittest
from types import SimpleNamespace
from unittest.mock import Mock, patch

import finance


class FintabloDiagnosticsTest(unittest.TestCase):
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
