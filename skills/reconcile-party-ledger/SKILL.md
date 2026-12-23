---
name: reconcile-party-ledger
description: "Reconcile a chemist, customer, or supplier account in Marg ERP against their statement by matching opening balance, vouchers, running balance, and pending bills. Use when: The owner asks to match a party statement, explain a balance mismatch, or verify what a party actually owes."
license: MIT
metadata:
  server: marg-mcp
  mcp-prompt: reconcile_party_ledger
  title: "Reconcile a party ledger"
---

# Reconcile a party ledger

Match a party's Marg ERP ledger statement against their bill-wise outstandings and any external statement provided by the user to pinpoint balance differences.

## When to use

The user asks to reconcile a chemist or supplier account, check why the ledger balance differs from pending bills, or verify receipts and credit notes.

## Steps

1. If the user gave a party name instead of a code, call `search_parties` first to resolve the exact `party_code`.
2. Call `get_party_ledger` with `party_code` and any requested `from_date` / `to_date`.
3. Compare `ledgerClosingBalance` against `pendingBillsTotal` and check `reconciliationDiff`.
4. If there is a difference or a mismatch against the user's external statement, inspect individual voucher entries (sales, receipts, expiry credit notes, journal adjustments) to isolate unadjusted on-account receipts or missing credit notes.
5. Present a concise reconciliation table: opening balance, total debits, total credits, closing balance, pending bills total, and the exact items explaining any variance.
