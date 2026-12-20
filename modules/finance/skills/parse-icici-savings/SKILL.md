---
name: parse-icici-savings
description: Deterministic CSV parser for synthetic ICICI-style savings account statements.
inputs: [csvText]
outputs: [openingMinor, closingMinor, transactions]
deterministic: true
needsProvider: false
---

# parse-icici-savings

Identifies statements containing the signature header:
`Transaction Date,Transaction Remarks,Withdrawal Amount (INR),Deposit Amount (INR),Balance (INR)`

All monetary amounts are converted directly to integer paise (never floats).
