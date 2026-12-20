-- Finance module schema v1 (Technical Spec §9).
-- Money is stored strictly as integer minor units (paise), NEVER floats.

CREATE TABLE IF NOT EXISTS accounts (
    id          TEXT PRIMARY KEY,
    name        TEXT NOT NULL UNIQUE,
    institution TEXT NOT NULL,
    currency    TEXT NOT NULL DEFAULT 'INR'
);

CREATE TABLE IF NOT EXISTS statements (
    id                     TEXT PRIMARY KEY,
    account_id             TEXT NOT NULL,
    source_hash            TEXT NOT NULL UNIQUE,
    format                 TEXT NOT NULL,
    opening_minor          INTEGER NOT NULL,
    closing_minor          INTEGER NOT NULL,
    computed_closing_minor INTEGER NOT NULL,
    reconciled             INTEGER NOT NULL,
    status                 TEXT NOT NULL CHECK (status IN ('ok', 'needs_review')),
    review_reason          TEXT,
    imported_at            TEXT NOT NULL,
    FOREIGN KEY (account_id) REFERENCES accounts(id)
);

CREATE TABLE IF NOT EXISTS transactions (
    id                  TEXT PRIMARY KEY,
    account_id          TEXT NOT NULL,
    date                TEXT NOT NULL,
    amount_minor        INTEGER NOT NULL,
    currency            TEXT NOT NULL DEFAULT 'INR',
    description_raw     TEXT NOT NULL,
    merchant            TEXT NOT NULL,
    category            TEXT NOT NULL,
    source_statement_id TEXT NOT NULL,
    confidence          REAL NOT NULL,
    needs_review        INTEGER NOT NULL DEFAULT 0,
    review_reason       TEXT,
    FOREIGN KEY (account_id) REFERENCES accounts(id),
    FOREIGN KEY (source_statement_id) REFERENCES statements(id)
);

CREATE INDEX IF NOT EXISTS idx_tx_date ON transactions(date);
CREATE INDEX IF NOT EXISTS idx_tx_category ON transactions(category);
CREATE INDEX IF NOT EXISTS idx_tx_review ON transactions(needs_review);

CREATE TABLE IF NOT EXISTS rules (
    id         TEXT PRIMARY KEY,
    pattern    TEXT NOT NULL UNIQUE,
    category   TEXT NOT NULL,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS recurring (
    id               TEXT PRIMARY KEY,
    merchant         TEXT NOT NULL UNIQUE,
    cadence          TEXT NOT NULL,
    avg_amount_minor INTEGER NOT NULL,
    last_date        TEXT NOT NULL
);
