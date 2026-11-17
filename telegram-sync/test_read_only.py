from __future__ import annotations

import ast
import unittest
from pathlib import Path

SERVICE_PATH = Path(__file__).with_name("service.py")
TREE = ast.parse(SERVICE_PATH.read_text(encoding="utf-8"), filename=str(SERVICE_PATH))

BLOCKED_METHODS = {
    "send_message", "send_file", "forward_messages", "edit_message",
    "delete_messages", "delete_dialog", "pin_message", "unpin_message",
    "mark_read", "send_read_acknowledge", "edit_permissions",
    "kick_participant", "invite_to_channel", "join_channel", "leave_channel",
    "create_channel", "create_group", "edit_admin", "edit_title", "edit_about",
    "edit_photo", "update_profile", "update_username", "log_out",
}

BLOCKED_RPC_REQUESTS = {
    "SendMessageRequest", "SendMediaRequest", "SendMultiMediaRequest",
    "ForwardMessagesRequest", "EditMessageRequest", "DeleteMessagesRequest",
    "DeleteHistoryRequest", "SendReactionRequest", "SendVoteRequest",
    "CreateChatRequest", "AddChatUserRequest", "DeleteChatUserRequest",
    "EditChatTitleRequest", "EditChatAdminRequest", "UpdatePinnedMessageRequest",
    "UnpinAllMessagesRequest", "InviteToChannelRequest", "JoinChannelRequest",
    "LeaveChannelRequest", "EditBannedRequest", "EditAdminRequest",
    "EditTitleRequest", "EditAboutRequest", "EditPhotoRequest",
    "DeleteChannelRequest", "CreateChannelRequest",
}


class TelegramReadOnlyTests(unittest.TestCase):
    def test_read_only_client_overrides_mutating_methods(self):
        client_class = next(
            node for node in TREE.body
            if isinstance(node, ast.ClassDef) and node.name == "ReadOnlyTelegramClient"
        )
        defined = {node.name for node in client_class.body if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef))}
        self.assertTrue(BLOCKED_METHODS.issubset(defined), BLOCKED_METHODS - defined)

    def test_raw_write_rpc_requests_are_blocked(self):
        assignment = next(
            node for node in TREE.body
            if isinstance(node, ast.Assign)
            and any(isinstance(target, ast.Name) and target.id == "READ_ONLY_BLOCKED_RPC_REQUESTS" for target in node.targets)
        )
        configured = ast.literal_eval(assignment.value)
        self.assertTrue(BLOCKED_RPC_REQUESTS.issubset(configured), BLOCKED_RPC_REQUESTS - configured)

    def test_service_instantiates_only_the_read_only_client(self):
        calls = [
            node for node in ast.walk(TREE)
            if isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id == "TelegramClient"
        ]
        self.assertEqual(calls, [], "Do not instantiate the unrestricted Telethon client.")

        read_only_calls = [
            node for node in ast.walk(TREE)
            if isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id == "ReadOnlyTelegramClient"
        ]
        self.assertTrue(read_only_calls, "The service must use ReadOnlyTelegramClient.")

    def test_no_direct_write_method_calls_exist(self):
        forbidden = BLOCKED_METHODS
        violations = []
        for node in ast.walk(TREE):
            if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute) and node.func.attr in forbidden:
                violations.append((node.func.attr, getattr(node, "lineno", 0)))
        self.assertEqual(violations, [], f"Direct Telegram write calls found: {violations}")


if __name__ == "__main__":
    unittest.main()
