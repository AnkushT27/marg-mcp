---
name: gst-and-tax-summary
description: "Compute GST slab-wise and HSN-wise taxable value, CGST, SGST, and total GST from Marg ERP invoices for GSTR-1 and GSTR-3B review, and flag missing GSTINs or HSN codes. Use when: The owner or CA asks for a GST summary, HSN summary, or pre-filing tax sanity check."
license: MIT
metadata:
  server: marg-mcp
  mcp-prompt: gst_and_tax_summary
  title: "GST and tax summary"
---

# GST and tax summary

Prepare a GSTR-1 (sales) or ITC (purchase) tax summary from Marg ERP bill line items with slab-wise and HSN-wise totals plus compliance checks.

## When to use

The user asks for monthly GST totals, HSN summary, B2B vs B2C invoice counts, or pre-filing checks for GSTR-1 or GSTR-3B.

## Steps

1. Call `get_gst_summary` for `type: "sale"` over the requested period (and `type: "purchase"` if comparing output GST against input tax credit).
2. Present a clean table by GST slab (0%, 5%, 12%, 18%, 28%) showing taxable value, CGST, SGST, total GST, and gross value.
3. Include the HSN-wise summary table sorted by taxable value.
4. Flag compliance exceptions: parties billed without a 15-character GSTIN (B2C or missing master data) and any line items mapped to `MISSING_HSN`.
5. Remind the user to cross-check inter-state IGST bills and credit/debit notes before final portal filing.
