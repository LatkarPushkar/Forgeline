# Corner Shop

A small order-pricing library for an online corner shop: product catalog,
shopping cart, stock reservation and checkout pricing (tax, shipping,
rounding). Pure Python 3.10+, standard library only.

```bash
python -m unittest discover -s tests -t .
```

## Modules

| Module | What it does |
|---|---|
| `shop/catalog.py` | Products (SKU, name, price in cents, category), lookup and search |
| `shop/cart.py` | Cart lines with quantities, per-line and per-cart limits |
| `shop/inventory.py` | Stock levels, reserving and releasing stock for an order |
| `shop/pricing.py` | Subtotal, tax by category, free-shipping threshold, totals |
| `shop/discounts.py` | Discount codes - **not built yet** (see the module docstring) |

Money is always integer cents. Rounding is half-up to the cent.
