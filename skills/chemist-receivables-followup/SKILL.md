---
name: chemist-receivables-followup
description: "Review bill-wise chemist and party outstandings in Marg ERP by aging bucket, area, and delivery route, prioritize overdue accounts, and draft polite collection follow-up messages. Use when: The owner asks who owes money, wants an overdue receivables list by route, or wants payment reminders."
license: MIT
metadata:
  server: marg-mcp
  mcp-prompt: chemist_receivables_followup
  title: "Chemist receivables follow-up"
---

# Chemist receivables follow-up

Review bill-wise party outstandings in Marg ERP, rank overdue chemists by aging and exposure, and prepare actionable collection follow-ups for field salesmen or WhatsApp reminders.

## When to use

The user asks for overdue bills, chemist/retailer receivables, route-wise collection targets, or payment follow-up drafts.

## Steps

1. Call `get_party_outstandings` (optionally filtered by `area`, `route`, `party_code`, or `min_overdue_days`).
2. For top overdue parties, call `search_parties` to retrieve their mobile number, credit limit, and credit days.
3. Summarize total pending receivables and aging buckets (0-30, 31-60, 61-90, and 90+ days).
4. Rank the top overdue accounts showing party name, area/route, pending amount, bill count, oldest overdue days, and whether they exceed their credit limit.
5. Draft concise, polite payment reminder messages citing the exact bill numbers, dates, and pending amounts (never send messages without explicit user confirmation).
