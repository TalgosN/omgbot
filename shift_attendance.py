"""Server-side client for the OMG Shift attendance Mini App."""

import os
import re
from urllib.parse import quote, urlsplit, parse_qs

import requests


API_URL = 'https://shift.omg-vr.ru/shift/api/bot/attendance/'
BOT_USERNAME = 'OMGVR_Admin_Bot'
APP_NAME = 'shift'


def enabled():
    return bool(os.getenv('SHIFT_ATTENDANCE_BOT_API_KEY', '').strip())


def _call(path, payload=None):
    try:
        response = requests.request(
            'POST' if payload is not None else 'GET', API_URL + path,
            json=payload, timeout=8,
            headers={'Authorization': 'Bearer ' + os.environ['SHIFT_ATTENDANCE_BOT_API_KEY'].strip()},
        )
        if response.status_code == 409:
            raise RuntimeError('Shift отклонил отметку. Проверьте смену в расписании.')
        if response.status_code in {401, 403}:
            raise RuntimeError('Shift не принял ключ интеграции. Сообщите администратору.')
        response.raise_for_status()
        result = response.json()
    except (requests.RequestException, ValueError) as error:
        raise RuntimeError('Shift временно не отвечает. Повторите проверку.') from error
    if not isinstance(result, dict):
        raise RuntimeError('Shift вернул неверный ответ.')
    return result


def begin(telegram_id, shift_id, action, bot_id):
    return _call('requests', {
        'telegramUserId': telegram_id, 'shiftId': shift_id, 'action': action,
        'telegramApp': {'botId': bot_id, 'username': BOT_USERNAME, 'shortName': APP_NAME},
    })


def status(request_id):
    return _call('requests/' + quote(request_id, safe=''))


def checked_url(result):
    request_id = result.get('requestId')
    if not isinstance(request_id, str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,128}', request_id):
        raise RuntimeError('Shift вернул неверный идентификатор проверки.')
    url = result.get('telegramUrl')
    parsed = urlsplit(url if isinstance(url, str) else '')
    if (
        parsed.scheme != 'https' or parsed.netloc != 't.me'
        or parsed.path.casefold() != f'/{BOT_USERNAME}/{APP_NAME}'.casefold()
        or parse_qs(parsed.query).get('startapp') != [request_id]
    ):
        raise RuntimeError('Shift не вернул ссылку на Mini App. Проверьте настройку BotFather.')
    return url
