---
name: stock-and-reorder-check
description: "Find zero-stock and low-stock SKUs in Marg ERP, cross-check recent sales velocity and active deal/free schemes, and prepare a manufacturer-wise purchase reorder sheet. Use when: The owner asks what is out of stock, what needs reordering, or wants a purchase order draft."
license: MIT
metadata:
  server: marg-mcp
  mcp-prompt: stock_and_reorder_check
  title: "Stock and reorder check"
---

# Stock and reorder check

Identify stockouts and fast-moving low-stock items in Marg ERP, group replenishment needs by manufacturer, and optionally validate a purchase order preview.

## When to use

The user asks for out-of-stock items, low-stock alerts, distributor reorder quantities, or manufacturer-wise purchase planning.

## Steps

1. Call `get_low_stock_reorder` with the requested `threshold` (default 20) and optional `company` filter.
2. For critical SKUs, call `search_products` to verify current MRP, purchase rate, packing/conversion, and active deal+free schemes.
3. Separate zero-stock fast-moving items (urgent) from low-stock buffer items.
4. Present a manufacturer-wise summary showing item count, suggested reorder quantity, and estimated purchase cost.
5. If the user wants to generate an order, call `create_order` with `preview: true` first to validate totals and warnings before any write.
