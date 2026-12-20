# Fixtures — SYNTHETIC statements only

**Hard rule, see AGENTS.md: real bank statements, real PII, or any real
user data must NEVER be placed in this directory, committed, or used in
tests/CI.**

Fixtures here are hand- or script-generated fake data that *mimics the
structure* of a real bank or card issuer's statement format (column
layout, header text, running-balance pattern) without containing any real
account, name, or transaction.

## What goes here (added in Sprint 4 of the build plan, M2)

- One subfolder per `parse-<bank>-<product>` skill, each with:
  - a synthetic input fixture (PDF/CSV/XLSX shaped like that issuer's
    real layout)
  - the expected parsed output (`Transaction[]` JSON)
  - at least one "broken" variant per format (e.g. a reconciliation
    mismatch) to exercise the review-queue path

## Why this matters

Parser golden tests, property tests, and the redaction-recall corpus
(Technical Spec §12) all run against this directory in CI. If real data
ever entered CI logs or the repo history, it would violate the Hub's core
privacy promise — so this rule is enforced in review, not just in docs.
