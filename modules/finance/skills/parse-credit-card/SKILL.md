---
name: parse-credit-card
description: Deterministic parser for synthetic Indian credit card CSV and extracted PDF statement text.
inputs: [text]
outputs: [format, openingMinor, closingMinor, transactions]
deterministic: true
needsProvider: false
---

# parse-credit-card

Handles:
- Credit card CSV headers (`Date,Description,Amount,Cr/Dr` or `Transaction Date,Merchant,Debit,Credit`)
- Credit card PDF extracted lines (`DD/MM/YYYY  MERCHANT DESCRIPTION  1,420.00 [Cr]`)

All charges are stored as negative integer paise (outflows) and payments/refunds
(`Cr`) as positive integer paise (inflows). Never uses floating-point arithmetic.
