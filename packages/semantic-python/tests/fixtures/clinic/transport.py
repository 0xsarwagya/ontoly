class Transport:
    def send(self, request):
        return request


class RetryingTransport(Transport):
    attempts: int
