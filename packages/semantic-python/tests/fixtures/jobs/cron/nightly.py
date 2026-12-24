import json

from billing.invoices import send_invoice


def nightly():
    send_invoice()
    json.dumps({})
