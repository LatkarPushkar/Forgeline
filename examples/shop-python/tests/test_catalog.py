import unittest

from shop.catalog import Catalog, CatalogError, Product


def sample():
    c = Catalog()
    c.add(Product("APL", "Apples 1kg", 250))
    c.add(Product("BRD", "Brown bread", 180))
    c.add(Product("SOAP", "Hand soap", 320, "household"))
    c.add(Product("OLD", "Apple juice (old label)", 199, active=False))
    return c


class CatalogTests(unittest.TestCase):
    def test_add_and_get(self):
        c = sample()
        self.assertEqual(c.get("BRD").price_cents, 180)
        self.assertEqual(len(c), 4)

    def test_rejects_blank_sku(self):
        with self.assertRaises(CatalogError):
            Catalog().add(Product("  ", "Nothing", 100))

    def test_rejects_zero_or_negative_price(self):
        for price in (0, -5):
            with self.subTest(price=price), self.assertRaises(CatalogError):
                Catalog().add(Product("X", "Bad", price))

    def test_accepts_one_cent_price(self):
        c = Catalog()
        c.add(Product("PENNY", "Penny sweet", 1))
        self.assertEqual(c.get("PENNY").price_cents, 1)

    def test_rejects_unknown_category(self):
        with self.assertRaises(CatalogError):
            Catalog().add(Product("X", "Thing", 100, "toys"))

    def test_rejects_duplicate_sku(self):
        c = sample()
        with self.assertRaises(CatalogError):
            c.add(Product("APL", "Other apples", 300))

    def test_unknown_sku_raises(self):
        with self.assertRaises(CatalogError):
            sample().get("NOPE")

    def test_search_is_case_insensitive_and_sorted(self):
        names = [p.name for p in sample().search("APPLE")]
        self.assertEqual(names, ["Apples 1kg"])

    def test_search_can_include_inactive(self):
        names = [p.name for p in sample().search("apple", include_inactive=True)]
        self.assertEqual(names, ["Apple juice (old label)", "Apples 1kg"])

    def test_blank_search_returns_nothing(self):
        self.assertEqual(sample().search("   "), [])


if __name__ == "__main__":
    unittest.main()
