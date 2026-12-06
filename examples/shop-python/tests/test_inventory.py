import unittest

from shop.inventory import Inventory, OutOfStock


class InventoryTests(unittest.TestCase):
    def setUp(self):
        self.inv = Inventory()
        self.inv.restock("APL", 5)
        self.inv.restock("SOAP", 2)

    def test_restock_must_be_positive(self):
        with self.assertRaises(ValueError):
            self.inv.restock("APL", 0)

    def test_reserve_reduces_available(self):
        self.inv.reserve([("APL", 3)])
        self.assertEqual(self.inv.available("APL"), 2)

    def test_reserve_exactly_all_stock(self):
        self.inv.reserve([("APL", 5)])
        self.assertEqual(self.inv.available("APL"), 0)

    def test_reserve_more_than_available_raises_with_details(self):
        with self.assertRaises(OutOfStock) as ctx:
            self.inv.reserve([("APL", 6)])
        self.assertEqual((ctx.exception.wanted, ctx.exception.available), (6, 5))

    def test_reserve_is_all_or_nothing(self):
        with self.assertRaises(OutOfStock):
            self.inv.reserve([("APL", 2), ("SOAP", 3)])
        self.assertEqual(self.inv.available("APL"), 5)

    def test_release_returns_stock(self):
        self.inv.reserve([("SOAP", 2)])
        self.inv.release([("SOAP", 1)])
        self.assertEqual(self.inv.available("SOAP"), 1)

    def test_cannot_release_more_than_reserved(self):
        self.inv.reserve([("SOAP", 1)])
        with self.assertRaises(ValueError):
            self.inv.release([("SOAP", 2)])

    def test_commit_ships_stock(self):
        self.inv.reserve([("APL", 2)])
        self.inv.commit([("APL", 2)])
        self.assertEqual(self.inv.available("APL"), 3)


if __name__ == "__main__":
    unittest.main()
