"""Shopping cart: lines of (SKU, quantity) with per-line and per-cart limits."""
from .catalog import Catalog

MAX_QTY_PER_LINE = 10
MAX_LINES = 25


class CartError(ValueError):
    """Raised when a cart operation breaks a rule."""


class Cart:
    def __init__(self, catalog: Catalog):
        self._catalog = catalog
        self._lines = {}

    def add(self, sku: str, qty: int = 1) -> None:
        if qty < 1:
            raise CartError("quantity must be at least 1")
        product = self._catalog.get(sku)
        if not product.active:
            raise CartError(f"{sku} is not for sale")
        current = self._lines.get(sku, 0)
        if current == 0 and len(self._lines) >= MAX_LINES:
            raise CartError("cart is full")
        if current + qty > MAX_QTY_PER_LINE:
            raise CartError(f"at most {MAX_QTY_PER_LINE} of one item")
        self._lines[sku] = current + qty

    def remove(self, sku: str, qty: int = None) -> None:
        if sku not in self._lines:
            raise CartError(f"{sku} is not in the cart")
        if qty is None or qty >= self._lines[sku]:
            del self._lines[sku]
        else:
            self._lines[sku] -= qty

    def quantity(self, sku: str) -> int:
        return self._lines.get(sku, 0)

    def lines(self) -> list:
        """[(product, qty)] in the order items were first added."""
        return [(self._catalog.get(sku), qty) for sku, qty in self._lines.items()]

    def item_count(self) -> int:
        return sum(self._lines.values())

    def is_empty(self) -> bool:
        return not self._lines
