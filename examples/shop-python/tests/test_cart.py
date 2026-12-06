import unittest

from shop import cart as cart_module
from shop.cart import Cart, CartError
from shop.catalog import Catalog, Product


def catalog():
    c = Catalog()
    c.add(Product("APL", "Apples 1kg", 250))
    c.add(Product("SOAP", "Hand soap", 320, "household"))
    c.add(Product("OLD", "Old stock", 100, active=False))
    return c


class CartTests(unittest.TestCase):
    def test_add_accumulates_quantity(self):
        cart = Cart(catalog())
        cart.add("APL", 2)
        cart.add("APL", 3)
        self.assertEqual(cart.quantity("APL"), 5)
        self.assertEqual(cart.item_count(), 5)

    def test_quantity_must_be_positive(self):
        with self.assertRaises(CartError):
            Cart(catalog()).add("APL", 0)

    def test_cannot_add_inactive_product(self):
        with self.assertRaises(CartError):
            Cart(catalog()).add("OLD")

    def test_line_limit_allows_exactly_ten(self):
        cart = Cart(catalog())
        cart.add("APL", 10)
        self.assertEqual(cart.quantity("APL"), 10)

    def test_line_limit_rejects_eleven(self):
        cart = Cart(catalog())
        cart.add("APL", 10)
        with self.assertRaises(CartError):
            cart.add("APL", 1)

    def test_cart_full_blocks_new_lines_but_not_existing(self):
        c = Catalog()
        for i in range(cart_module.MAX_LINES + 1):
            c.add(Product(f"P{i}", f"Product {i}", 100))
        cart = Cart(c)
        for i in range(cart_module.MAX_LINES):
            cart.add(f"P{i}")
        with self.assertRaises(CartError):
            cart.add(f"P{cart_module.MAX_LINES}")
        cart.add("P0")  # an existing line can still grow
        self.assertEqual(cart.quantity("P0"), 2)

    def test_partial_remove_keeps_line(self):
        cart = Cart(catalog())
        cart.add("APL", 4)
        cart.remove("APL", 1)
        self.assertEqual(cart.quantity("APL"), 3)

    def test_remove_all_drops_line(self):
        cart = Cart(catalog())
        cart.add("APL", 2)
        cart.remove("APL", 2)
        self.assertTrue(cart.is_empty())

    def test_remove_missing_raises(self):
        with self.assertRaises(CartError):
            Cart(catalog()).remove("APL")

    def test_lines_keep_insertion_order(self):
        cart = Cart(catalog())
        cart.add("SOAP")
        cart.add("APL", 2)
        self.assertEqual([(p.sku, q) for p, q in cart.lines()], [("SOAP", 1), ("APL", 2)])


if __name__ == "__main__":
    unittest.main()
