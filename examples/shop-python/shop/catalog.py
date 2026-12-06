"""Product catalog: products are identified by SKU; prices are integer cents."""
from dataclasses import dataclass

CATEGORIES = ("grocery", "household", "alcohol", "books")


class CatalogError(ValueError):
    """Raised for invalid products or unknown SKUs."""


@dataclass(frozen=True)
class Product:
    sku: str
    name: str
    price_cents: int
    category: str = "grocery"
    active: bool = True


class Catalog:
    def __init__(self):
        self._products = {}

    def add(self, product: Product) -> None:
        if not product.sku or not product.sku.strip():
            raise CatalogError("SKU is required")
        if product.price_cents <= 0:
            raise CatalogError("price must be positive")
        if product.category not in CATEGORIES:
            raise CatalogError(f"unknown category: {product.category}")
        if product.sku in self._products:
            raise CatalogError(f"duplicate SKU: {product.sku}")
        self._products[product.sku] = product

    def get(self, sku: str) -> Product:
        product = self._products.get(sku)
        if product is None:
            raise CatalogError(f"unknown SKU: {sku}")
        return product

    def search(self, text: str, include_inactive: bool = False) -> list:
        needle = text.strip().lower()
        if not needle:
            return []
        found = [
            p for p in self._products.values()
            if needle in p.name.lower() and (include_inactive or p.active)
        ]
        return sorted(found, key=lambda p: p.name)

    def __len__(self) -> int:
        return len(self._products)
