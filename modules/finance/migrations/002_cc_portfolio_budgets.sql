-- Finance module schema v2: Spend Tracker budgets + Portfolio Manager holdings.
-- Money is stored strictly as integer minor units (paise), NEVER floats.

CREATE TABLE IF NOT EXISTS category_budgets (
    category          TEXT PRIMARY KEY,
    monthly_cap_minor INTEGER NOT NULL CHECK (monthly_cap_minor >= 0),
    updated_at        TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS holdings (
    id                  TEXT PRIMARY KEY,
    name                TEXT NOT NULL,
    asset_class         TEXT NOT NULL,
    units               REAL NOT NULL,
    avg_cost_minor      INTEGER NOT NULL CHECK (avg_cost_minor >= 0),
    current_price_minor INTEGER NOT NULL CHECK (current_price_minor >= 0),
    updated_at          TEXT NOT NULL
);
