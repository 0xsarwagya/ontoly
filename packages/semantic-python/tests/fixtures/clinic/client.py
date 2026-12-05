from typing import Optional

import httpx

from . import store
from .transport import RetryingTransport, Transport


class Settings:
    transport: Optional[Transport]


class Client:
    settings: Settings

    def __init__(self, transport: Transport, fallback, retrying: "RetryingTransport | None" = None, clock=None):
        self._clock = clock
        self._transport = transport
        self._cache: "store.Store | None" = None
        self._backup = store.Store()
        self._retrying = retrying
        self._fallback = fallback
        self._http = httpx.Client()
        self._conflicting = Transport()
        self._unpacked = Transport()
        self._unpacked, self._other = fallback

    def reset(self):
        self._conflicting = store.Store()

    def send_through_parameter(self):
        return self._transport.send(1)

    def load_through_annotation(self):
        return self._cache.load()

    def load_through_constructor(self):
        return self._backup.load()

    def send_through_inherited_method(self):
        return self._retrying.send(2)

    def send_through_class_annotations(self):
        return self.settings.transport.send(3)

    def call_untyped_fields(self):
        self._fallback.send(4)
        self._http.send(5)
        self._conflicting.send(6)
        self._unpacked.send(7)

    def call_injected_callable(self):
        return self._clock()


class AuditedClient(Client):
    def send_through_inherited_field(self):
        return self._transport.send(8)

    def resend(self):
        return self.send_through_parameter()
