"""Schemathesis hooks for the Kithwire gateway (scripts/schemathesis/run.ts).

Client routes carry the session token as a Bearer credential; /admin routes
carry the run's API key instead. Generated requests never roll or
revoke that key itself: its id is replaced with a fresh one.
"""

import os
import uuid

import schemathesis

TOKEN = os.environ["KITHWIRE_TOKEN"]
API_KEY = os.environ["KITHWIRE_API_KEY"]
API_KEY_ID = os.environ["KITHWIRE_API_KEY_ID"]


@schemathesis.hook
def before_call(ctx, case, **kwargs):
    headers = dict(case.headers or {})
    if case.formatted_path.startswith("/admin/"):
        headers["Authorization"] = f"Bearer {API_KEY}"
        parameters = case.path_parameters or {}
        if parameters.get("keyId") == API_KEY_ID:
            case.path_parameters = {**parameters, "keyId": str(uuid.uuid4())}
    else:
        headers["Authorization"] = f"Bearer {TOKEN}"
    case.headers = headers


@schemathesis.hook
def filter_failure(ctx, failure, case, response):
    """Drops what is not the gateway's to fix.

    Node refuses request heads over 16 KiB with 431 before any route runs.
    Schemathesis 4.29 sometimes reports its own "Default positive test case"
    as schema-violating data the API accepted.
    """
    if response.status_code == 431:
        return False
    return "positive test case" not in getattr(failure, "message", "")
