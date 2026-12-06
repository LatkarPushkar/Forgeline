"""Stock levels and reservations. Reserved stock is not available to others."""


class OutOfStock(Exception):
    def __init__(self, sku: str, wanted: int, available: int):
        super().__init__(f"{sku}: wanted {wanted}, only {available} available")
        self.sku, self.wanted, self.available = sku, wanted, available


class Inventory:
    def __init__(self):
        self._on_hand = {}
        self._reserved = {}

    def restock(self, sku: str, qty: int) -> None:
        if qty <= 0:
            raise ValueError("restock quantity must be positive")
        self._on_hand[sku] = self._on_hand.get(sku, 0) + qty

    def available(self, sku: str) -> int:
        return self._on_hand.get(sku, 0) - self._reserved.get(sku, 0)

    def reserve(self, lines: list) -> None:
        """Reserve every (sku, qty) or none of them."""
        for sku, qty in lines:
            if self.available(sku) < qty:
                raise OutOfStock(sku, qty, self.available(sku))
        for sku, qty in lines:
            self._reserved[sku] = self._reserved.get(sku, 0) + qty

    def release(self, lines: list) -> None:
        for sku, qty in lines:
            held = self._reserved.get(sku, 0)
            if qty > held:
                raise ValueError(f"{sku}: cannot release {qty}, only {held} reserved")
            self._reserved[sku] = held - qty

    def commit(self, lines: list) -> None:
        """Ship reserved stock: it leaves both reserved and on-hand."""
        self.release(lines)
        for sku, qty in lines:
            self._on_hand[sku] -= qty
