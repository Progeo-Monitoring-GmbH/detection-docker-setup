"""The browser's client (frontend/src/main/vault) against this backend - the
real one, not the stand-in server of the frontend's own specs.

The test serves /v1/vault/ over a local port, lets the frontend's
liveBackend.spec.ts work against it with the TypeScript client (keys,
sharing, items, lookup, rotation, master password), and then looks with the
reference client at what the browser left behind - and the other way round:
the browser opens what the reference client shared with it. Together with
the fixed vectors of both sides (test_vault_protocol.py) this shows that the
two implementations of the protocol are one.

Needs Node and the frontend's installed packages; skipped without them."""

import json
import os
import shutil
import subprocess
import tempfile
import time
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

import pytest
from rest_framework.test import APIClient

from progeo.vault.models import VaultAudit, VaultItem, VaultKeyset, VaultMember
from progeo.vault.tests import helpers as h

pytestmark = pytest.mark.django_db

FRONTEND = Path(__file__).resolve().parents[3] / "frontend"
SPEC = "src/main/vault/liveBackend.spec.ts"
NPX = shutil.which("npx")
TIMEOUT = 240

# What the browser's client writes (liveBackend.spec.ts) - none of it may reach the database in the clear.
BROWSER_MASTER = "Browser-Hauptpasswort-Übung-4711"
BROWSER_META = {"name": "Kundenportal (neu)", "username": "technik@progeo.example",
                "urls": ["https://portal.example.com/login"]}
BROWSER_SECRET = {"password": "Portal-Passwort-geheim-0815", "notes": "PIN 2468"}
# What the reference client shares with the browser.
META = {"name": "Großhandel", "username": "einkauf@progeo.example", "urls": ["https://shop.lieferant.example/konto"]}
SECRET = {"password": "Lieferanten-Passwort-geheim-4711", "notes": "Kundennummer 0815"}


def _bridge(users):
    """A local HTTP server in front of the views: every request runs here, in
    the test's thread - in its database transaction. Who asks is told by the
    X-Test-User header (the login itself is not what this test is about)."""

    class Handler(BaseHTTPRequestHandler):
        def _handle(self):
            length = int(self.headers.get("Content-Length") or 0)
            body = self.rfile.read(length) if length else b""
            api = APIClient()
            user = users.get(self.headers.get("X-Test-User"))
            if user is not None:
                api.force_authenticate(user=user)
            extra = {}
            if self.headers.get("X-Vault-Session"):
                extra["HTTP_X_VAULT_SESSION"] = self.headers["X-Vault-Session"]
            response = api.generic(self.command, self.path, data=body, content_type="application/json", **extra)
            content = response.content
            self.send_response(response.status_code)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(content)))
            self.end_headers()
            self.wfile.write(content)

        do_GET = do_POST = do_PUT = do_PATCH = do_DELETE = _handle

        def log_message(self, *args):
            pass

    server = HTTPServer(("127.0.0.1", 0), Handler)
    server.timeout = 0.2
    return server


def _run_browser_client(server, shared_file, phase):
    """Run the frontend's spec against the bridge, answering its requests meanwhile."""
    env = {**os.environ, "VAULT_LIVE_URL": f"http://127.0.0.1:{server.server_address[1]}",
           "VAULT_LIVE_FILE": str(shared_file), "VAULT_LIVE_PHASE": str(phase)}
    with tempfile.TemporaryFile() as output:
        process = subprocess.Popen([NPX, "vitest", "run", SPEC, "--reporter=dot"],
                                   cwd=FRONTEND, env=env, stdout=output, stderr=subprocess.STDOUT)
        try:
            deadline = time.monotonic() + TIMEOUT
            while process.poll() is None:
                server.handle_request()
                assert time.monotonic() < deadline, "the browser client did not finish"
        finally:
            if process.poll() is None:
                process.kill()
                process.wait()
        output.seek(0)
        text = output.read().decode("utf-8", "replace")
    assert process.returncode == 0, text[-6000:]
    # Not skipped: the spec really ran against this backend.
    assert "1 passed" in text, text[-3000:]


@pytest.mark.skipif(NPX is None or not (FRONTEND / "node_modules" / "vitest").exists(),
                    reason="needs Node and the frontend's installed packages (npm ci in frontend/)")
def test_the_browser_client_and_this_backend_understand_each_other(tmp_path):
    alice, bob = h.member(h.USE, h.SHARE), h.member(h.USE, h.SHARE)
    carol = h.client()  # set up by the reference client
    users = {str(user.pk): user for user in (alice, bob, carol.user)}
    shared_file = tmp_path / "live.json"
    shared_file.write_text(json.dumps({"users": {"alice": alice.pk, "bob": bob.pk, "carol": carol.user.pk}}),
                           encoding="utf-8")
    server = _bridge(users)
    try:
        # -- 1: the browser's client sets up, shares, rotates, changes the master password
        _run_browser_client(server, shared_file, 1)
        made = json.loads(shared_file.read_text(encoding="utf-8"))["browser"]

        # The reference client reads what the browser wrote - with a key the browser sealed and signed for it.
        assert carol.vault_name(made["vault"]) == "Technik"
        assert carol.pinned[alice.pk] == made["fingerprint"]
        items = {item["id"]: item for item in carol.items(made["vault"])}
        assert set(items) == {made["item"], made["second"]}
        assert items[made["item"]]["meta"] == BROWSER_META
        assert carol.item(made["item"])["secret"] == BROWSER_SECRET
        assert [item["id"] for item in carol.lookup("https://login.portal.example.com/")] == [made["item"]]
        vault = carol.vaults()[made["vault"]]
        assert (vault["key_version"], vault["role"], vault["rotation_required"]) == (2, "reader", False)
        # Bob was removed before the key was renewed.
        members = set(VaultMember.objects.using(h.DB).filter(vault_id=made["vault"]).values_list("user_id", flat=True))
        assert members == {alice.pk, carol.user.pk}

        # The server holds ciphertext only: nothing the browser typed is in the database.
        stored = json.dumps([
            list(VaultItem.objects.using(h.DB).values("meta", "secret", "wrapped_item_key")),
            list(VaultKeyset.objects.using(h.DB).values()),
            list(VaultAudit.objects.using(h.DB).values("action", "detail")),
        ], default=str, ensure_ascii=False)
        for plain in (BROWSER_MASTER, "Hauptpasswort", "Kundenportal", "technik@progeo.example", "portal.example.com",
                      BROWSER_SECRET["password"], "PIN 2468", "zweites-geheimnis", "Technik"):
            assert plain not in stored, plain
        actions = set(VaultAudit.objects.using(h.DB).filter(user_id=alice.pk).values_list("action", flat=True))
        assert {"keys_enrolled", "unlocked", "vault_created", "member_added", "item_created", "item_secret_read",
                "member_removed", "vault_rotated", "password_changed", "unlock_failed", "locked"} <= actions

        # -- 2: the browser's client reads what the reference client shares with it
        vault_id = carol.create_vault("Lieferanten")
        item_id = carol.create_item(vault_id, META, SECRET)
        assert carol.add_member(vault_id, alice, "reader").status_code == 201
        shared_file.write_text(json.dumps({
            "users": {"alice": alice.pk, "bob": bob.pk, "carol": carol.user.pk},
            "reference": {"vault": vault_id, "item": item_id, "name": "Lieferanten", "meta": META, "secret": SECRET},
        }), encoding="utf-8")
        _run_browser_client(server, shared_file, 2)
        assert VaultAudit.objects.using(h.DB).filter(
            user_id=alice.pk, action="item_secret_read", item_id=item_id).count() == 1
    finally:
        server.server_close()
