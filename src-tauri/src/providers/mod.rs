//! Provider adapters (Technical Spec §8.4).
//!
//! `providers/` and `privacy/` are the ONLY places in this codebase allowed
//! to import a network client. See AGENTS.md and scripts/egress-grep.mjs,
//! which enforces this mechanically in CI.
//!
//! M0/M1 scope: this module currently exposes only the `local` adapter
//! (Ollama / freellmapi on loopback). It is NOT yet wired through the
//! privacy gateway (preview, redaction, cost log, audit) — that pipeline
//! is the M1 milestone. Calling `local_provider_test` directly from the UI
//! right now is a temporary scaffolding shortcut to prove the round trip
//! works; once the gateway exists, no provider call may bypass it.

pub mod adapter;
pub mod local;
pub mod mock;
