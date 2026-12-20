---
name: parse-hdfc-savings
description: Deterministic CSV parser for synthetic HDFC-style savings account statements.
inputs: [csvText]
outputs: [openingMinor, closingMinor, transactions]
deterministic: true
needsProvider: false
---

# parse-hdfc-savings

Identifies statements containing the signature header:
`Date,Narration,Chq/Ref No,Value Dt,Withdrawal Amt,Deposit Amt,Closing Balance`

Optional metadata preamble lines supported:
- `# Opening Balance: <amount>`
- `# Closing Balance: <amount>`
- `# Account: <label>`

All monetary amounts are converted directly to integer paise (never floats).
