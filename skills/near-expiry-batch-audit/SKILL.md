---
name: near-expiry-batch-audit
description: "Audit expired and near-expiry pharma and FMCG batches in Marg ERP, quantify cost and MRP value at risk, and build a supplier expiry-return or clearance plan. Use when: The owner asks which batches are expiring soon, wants an expiry return list for stockists/manufacturers, or wants to reduce expiry write-offs."
license: MIT
metadata:
  server: marg-mcp
  mcp-prompt: near_expiry_batch_audit
  title: "Near-expiry batch audit"
---

# Near-expiry batch audit

Audit expired and near-expiry batches in Marg ERP so distributors and retail chemists can return eligible stock to suppliers on time or push clearance schemes before write-offs occur.

## When to use

The user asks for expiring medicines/batches, wants to check stock expiring in the next 30, 60, or 90 days, or wants a supplier-wise expiry return summary.

## Steps

1. Call `get_expiry_report` with `days_ahead` (default 90, or whatever window the user requested) and `include_expired: true`.
2. If the user asks about a specific manufacturer or medicine, pass `company` or follow up with `get_batch_stock`.
3. Present a clear executive summary first:
   - Total batches at risk, total cost value at risk (at purchase rate), and total MRP value at risk.
   - Breakdown by urgency bucket: Expired (quarantine and supplier return claim), 0-30 days (urgent clearance or return), 31-60 days (push via scheme/salesmen), and 61-90 days (monitor and prioritize FEFO billing).
4. Group the highest-value batches by manufacturer/company and supplier code so the team can raise expiry credit notes cleanly.
5. Flag any batches with positive `breakageQty` separately as breakage/damage stock.
