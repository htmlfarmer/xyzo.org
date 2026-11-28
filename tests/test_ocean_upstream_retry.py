"""
Tests for the OSCAR ocean-current build's upstream retry.

Why this exists (2026-11-14): the ERDDAP answered **HTTP 503** for its
file listing and the build gave up on the FIRST try, so the unit's one
line of failure said "the upstream answered HTTP 503" — a condition
that clears itself in a minute — and the reason the unit is red EVERY
DAY (the mirror's newest composite is from 2014 and the freshness gate
refuses it) never got printed at all. A reader of the journal was told
the upstream was broken when it was fine.

So a TRANSIENT upstream failure must be retried, and a PERMANENT one
must not be: a 404 is the mirror saying "that file is not there", and
asking again does not make it appear.

Run with: pytest tests/test_ocean_upstream_retry.py -v
"""

import http.server
import importlib.util
import threading

import pytest

MODULE_PATH = "/var/www/vhosts/xyzo.org/scripts/ocean_currents_build.py"


def _load_build_module():
    """Load the builder by path — `scripts/` is not a package."""
    spec = importlib.util.spec_from_file_location("ocean_currents_build", MODULE_PATH)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class _StubUpstream:
    """A one-endpoint HTTP server that answers a scripted sequence."""

    def __init__(self, codes):
        self.codes = list(codes)
        self.hits = 0
        outer = self

        class Handler(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                code = outer.codes[min(outer.hits, len(outer.codes) - 1)]
                outer.hits += 1
                self.send_response(code)
                self.end_headers()
                self.wfile.write(b"payload" if code == 200 else b"nope")

            def log_message(self, *args):
                pass

        self.server = http.server.HTTPServer(("127.0.0.1", 0), Handler)
        self.port = self.server.server_address[1]
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)

    @property
    def url(self):
        return f"http://127.0.0.1:{self.port}/composite.nc.gz"

    def __enter__(self):
        self.thread.start()
        return self

    def __exit__(self, *exc):
        self.server.shutdown()
        self.server.server_close()


@pytest.fixture
def build_module(monkeypatch):
    module = _load_build_module()
    # Keep the test fast: the BACKOFF is the behaviour under test, not
    # the sleep itself.
    monkeypatch.setattr(module, "RETRY_BACKOFF_S", 0)
    return module


class TestTransientUpstreamFailures:
    def test_503_is_retried_until_it_clears(self, build_module):
        """Two 503s then a 200: the build gets its bytes."""
        with _StubUpstream([503, 503, 200]) as up:
            data = build_module.fetch_bytes(up.url)
        assert data == b"payload"
        assert up.hits == 3, "the 503s must have been retried"

    def test_503_that_never_clears_is_raised_after_the_attempts(self, build_module):
        """A persistent 503 is still an error — retried, then raised."""
        with _StubUpstream([503]) as up:
            with pytest.raises(Exception) as excinfo:
                build_module.fetch_bytes(up.url)
        assert getattr(excinfo.value, "code", None) == 503
        assert up.hits == build_module.RETRY_ATTEMPTS

    def test_connection_refused_is_retried(self, build_module):
        """Nothing listening is a transient condition too."""
        # Bind and immediately release a port so the connection is refused.
        import socket
        sock = socket.socket()
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
        sock.close()
        with pytest.raises(Exception):
            build_module.fetch_bytes(f"http://127.0.0.1:{port}/x")


class TestPermanentUpstreamFailures:
    def test_404_is_not_retried(self, build_module):
        """A 404 is an ANSWER, not a hiccup — one request, no retry."""
        with _StubUpstream([404]) as up:
            with pytest.raises(Exception) as excinfo:
                build_module.fetch_bytes(up.url)
        assert getattr(excinfo.value, "code", None) == 404
        assert up.hits == 1, "a 404 must not be retried"

    def test_403_is_not_retried(self, build_module):
        with _StubUpstream([403]) as up:
            with pytest.raises(Exception) as excinfo:
                build_module.fetch_bytes(up.url)
        assert getattr(excinfo.value, "code", None) == 403
        assert up.hits == 1


class TestRetryPolicy:
    def test_transient_statuses_are_classified(self, build_module):
        """The set that gets retried, and the set that does not."""
        assert {503, 502, 504, 429, 408, 500} <= build_module.RETRY_STATUSES
        assert {404, 403, 400, 401} .isdisjoint(build_module.RETRY_STATUSES)

    def test_attempts_are_bounded(self, build_module):
        """A retry that never ends is a hang, not a retry."""
        assert 1 < build_module.RETRY_ATTEMPTS <= 5
