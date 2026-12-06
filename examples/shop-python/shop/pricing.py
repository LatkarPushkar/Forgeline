"""Checkout pricing: subtotal, tax by category, shipping, total. Integer cents."""
from decimal import Decimal, ROUND_HALF_UP

TAX_RATES = {"grocery": Decimal("0.05"), "household": Decimal("0.20"), "alcohol": Decimal("0.25"), "books": Decimal("0")}
SHIPPING_CENTS = 499
FREE_SHIPPING_FROM_CENTS = 5000


def round_cents(value: Decimal) -> int:
    return int(value.quantize(Decimal("1"), rounding=ROUND_HALF_UP))


def subtotal(lines: list) -> int:
    return sum(product.price_cents * qty for product, qty in lines)


def tax(lines: list) -> int:
    total = Decimal(0)
    for product, qty in lines:
        total += Decimal(product.price_cents * qty) * TAX_RATES[product.category]
    return round_cents(total)


def shipping(subtotal_cents: int) -> int:
    if subtotal_cents == 0:
        return 0
    if subtotal_cents >= FREE_SHIPPING_FROM_CENTS:
        return 0
    return SHIPPING_CENTS


def quote(lines: list) -> dict:
    """The checkout summary shown to the customer."""
    sub = subtotal(lines)
    t = tax(lines)
    ship = shipping(sub)
    return {"subtotal": sub, "tax": t, "shipping": ship, "total": sub + t + ship}
