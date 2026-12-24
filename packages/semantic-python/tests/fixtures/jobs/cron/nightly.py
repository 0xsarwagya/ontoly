import json

from billing.invoices import send_invoice


def nightly():
    send_invoice()
    json.dumps({})


def weekly(élément):
    élément.dumps()


try:
    from vendor_billing import dumps
except ImportError:
    from billing.invoices import dumps


def monthly():
    dumps()
