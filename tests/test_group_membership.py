import types
import unittest
from unittest.mock import Mock, patch

import group_membership


class GroupMembershipTest(unittest.TestCase):
    def setUp(self):
        group_membership.clear_membership_cache()

    def tearDown(self):
        group_membership.clear_membership_cache()

    def test_active_membership_is_cached(self):
        bot = Mock()
        bot.get_chat_member.return_value = types.SimpleNamespace(status='member')

        self.assertTrue(group_membership.is_main_group_member(bot, -100, 123))
        self.assertTrue(group_membership.is_main_group_member(bot, -100, 123))
        bot.get_chat_member.assert_called_once_with(-100, 123)

    def test_left_member_and_api_failure_are_denied(self):
        left_bot = Mock()
        left_bot.get_chat_member.return_value = types.SimpleNamespace(status='left')
        failed_bot = Mock()
        failed_bot.get_chat_member.side_effect = RuntimeError('telegram unavailable')

        self.assertFalse(group_membership.is_main_group_member(left_bot, -100, 123))
        self.assertFalse(group_membership.is_main_group_member(failed_bot, -100, 456))

    def test_outage_only_trusts_recent_success_without_extending_it(self):
        bot = Mock()
        bot.get_chat_member.return_value = types.SimpleNamespace(status='member')
        with patch.object(group_membership.time, 'monotonic', return_value=100):
            self.assertTrue(group_membership.is_main_group_member(bot, -100, 123, tolerate_outage=True))
        bot.get_chat_member.side_effect = RuntimeError('offline')
        with patch.object(group_membership.time, 'monotonic', return_value=161):
            self.assertTrue(group_membership.is_main_group_member(bot, -100, 123, tolerate_outage=True))
        with patch.object(group_membership.time, 'monotonic', return_value=701):
            with self.assertRaises(group_membership.MembershipUnavailable):
                group_membership.is_main_group_member(bot, -100, 123, tolerate_outage=True)

    def test_unknown_user_outage_is_not_cached_as_access_denial(self):
        bot = Mock()
        bot.get_chat_member.side_effect = RuntimeError('offline')
        with patch.object(group_membership.time, 'monotonic', return_value=100):
            for _ in range(2):
                with self.assertRaises(group_membership.MembershipUnavailable):
                    group_membership.is_main_group_member(bot, -100, 123, tolerate_outage=True)
        bot.get_chat_member.side_effect = None
        bot.get_chat_member.return_value = types.SimpleNamespace(status='member')
        with patch.object(group_membership.time, 'monotonic', return_value=106):
            self.assertTrue(group_membership.is_main_group_member(bot, -100, 123, tolerate_outage=True))
        self.assertEqual(bot.get_chat_member.call_count, 2)

    def test_confirmed_departure_revokes_grace(self):
        bot = Mock()
        bot.get_chat_member.return_value = types.SimpleNamespace(status='member')
        with patch.object(group_membership.time, 'monotonic', return_value=100):
            group_membership.is_main_group_member(bot, -100, 123, tolerate_outage=True)
        bot.get_chat_member.return_value = types.SimpleNamespace(status='left')
        with patch.object(group_membership.time, 'monotonic', return_value=161):
            self.assertFalse(group_membership.is_main_group_member(bot, -100, 123, tolerate_outage=True))
        bot.get_chat_member.side_effect = RuntimeError('offline')
        with patch.object(group_membership.time, 'monotonic', return_value=222):
            with self.assertRaises(group_membership.MembershipUnavailable):
                group_membership.is_main_group_member(bot, -100, 123, tolerate_outage=True)


if __name__ == '__main__':
    unittest.main()
