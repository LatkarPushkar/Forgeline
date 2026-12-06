import unittest
from decimal import Decimal

from shop import pricing
from shop.catalog import Product

APPLES = Product("APL", "Apples 1kg", 250)                 # grocery 5%
SOAP = Product("SOAP", "Hand soap", 320, "household")      # 20%
WINE = Product("WINE", "Red wine", 900, "alcohol")         # 25%
BOOK = Product("BOOK", "Novel", 1299, "books")             # 0%


class PricingTests(unittest.TestCase):
    def test_subtotal(self):
        self.assertEqual(pricing.subtotal([(APPLES, 2), (SOAP, 1)]), 820)

    def test_tax_by_category(self):
        # 500*5% + 320*20% + 900*25% + 1299*0% = 25 + 64 + 225 = 314
        self.assertEqual(pricing.tax([(APPLES, 2), (SOAP, 1), (WINE, 1), (BOOK, 1)]), 314)

    def test_tax_rounds_half_up(self):
        self.assertEqual(pricing.round_cents(Decimal("12.5")), 13)
        self.assertEqual(pricing.round_cents(Decimal("12.49")), 12)

    def test_shipping_charged_below_threshold(self):
        self.assertEqual(pricing.shipping(4999), pricing.SHIPPING_CENTS)

    def test_free_shipping_at_threshold(self):
        self.assertEqual(pricing.shipping(5000), 0)

    def test_no_shipping_for_empty_order(self):
        self.assertEqual(pricing.shipping(0), 0)

    def test_quote_totals(self):
        q = pricing.quote([(APPLES, 2)])
        self.assertEqual(q, {"subtotal": 500, "tax": 25, "shipping": 499, "total": 1024})


if __name__ == "__main__":
    unittest.main()
