"""helper/account_db.py: the database of an account's rows ("default", the
demo database for the demo account) and the default account - what
AccountMiddleware (request.account) and Account.db_name used to provide."""
import pytest
from django.conf import settings
from django.db import connections
from django.test import Client
from django.test.utils import CaptureQueriesContext

from progeo.helper import account_db as helper
from progeo.helper.demo import DEMO_ACCOUNT_HASH, LEGACY_PARTNER_HASH
from progeo.tests import factories as f
from progeo.v1.models import Account


@pytest.fixture(autouse=True)
def fresh_default_account():
    helper.forget_default_account()
    yield
    helper.forget_default_account()


def test_unknown_path_runs_no_query():
    """Bot scans (/wallet.txt, /.env, ...) answered with a 404 must not touch the database."""
    Client().get("/wallet-export.json")  # once per process: the demo/project database registration
    with CaptureQueriesContext(connections["default"]) as queries:
        response = Client().get("/wallet-export.json")
    assert response.status_code == 404
    assert [q["sql"] for q in queries] == []


def test_default_account_is_account_1_loaded_once():
    with CaptureQueriesContext(connections["default"]) as queries:
        first = helper.default_account()
        second = helper.default_account()
    assert first.pk == helper.DEFAULT_ACCOUNT_ID == 1
    assert second is first
    assert len(queries) == 1


def test_every_account_but_the_demo_lives_in_default():
    customer = f.make_account(db_name="some_other_db")  # the stored field is no longer read
    demo = Account(name="Demo", raw_hash=DEMO_ACCOUNT_HASH, db_name="default")
    partner = Account(name="Demo Partner", raw_hash=LEGACY_PARTNER_HASH)

    assert helper.account_db(customer) == "default"
    assert helper.account_db(None) == "default"
    assert helper.account_db(demo) == helper.account_db(partner) == settings.DEMO_DATABASE
    assert helper.is_demo_account(demo) and not helper.is_demo_account(customer)


def test_database_account_of_the_daily_report():
    assert helper.database_account("default").pk == helper.DEFAULT_ACCOUNT_ID
    assert helper.database_account("no_such_db") is None
