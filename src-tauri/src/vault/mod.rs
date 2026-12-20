//! Vault (Technical Spec §8.1).
//!
//! Stores provider API keys and DB master key material in the OS keychain
//! (Windows Credential Manager, via the `keyring` crate). Keys are loaded
//! into memory only for the duration of a call — never written to plain
//! files, never logged, and the UI never displays a full key after entry
//! (only the last four characters).

pub mod commands;

use keyring::Entry;

const SERVICE_NAME: &str = "local-first-ai-hub";

pub struct Vault;

impl Vault {
    /// Stores a secret under a given key id (e.g. "provider:openai",
    /// "module-db-key:finance"). Overwrites any existing value.
    pub fn store(key_id: &str, secret: &str) -> anyhow::Result<()> {
        let entry = Entry::new(SERVICE_NAME, key_id)?;
        entry.set_password(secret)?;
        Ok(())
    }

    /// Retrieves a secret. Returns Err if nothing is stored under that id.
    pub fn retrieve(key_id: &str) -> anyhow::Result<String> {
        let entry = Entry::new(SERVICE_NAME, key_id)?;
        Ok(entry.get_password()?)
    }

    pub fn delete(key_id: &str) -> anyhow::Result<()> {
        let entry = Entry::new(SERVICE_NAME, key_id)?;
        entry.delete_password()?;
        Ok(())
    }

    /// For UI display only — never return the full key to the frontend.
    pub fn last_four(secret: &str) -> String {
        let chars: Vec<char> = secret.chars().collect();
        if chars.len() <= 4 {
            "*".repeat(chars.len())
        } else {
            let tail: String = chars[chars.len() - 4..].iter().collect();
            format!("{}{}", "*".repeat(chars.len() - 4), tail)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::Vault;

    #[test]
    fn masks_all_but_last_four_safely() {
        assert_eq!(Vault::last_four("sk-123456"), "*****3456");
        assert_eq!(Vault::last_four("abcd"), "****");
        assert_eq!(Vault::last_four(""), "");
        assert_eq!(Vault::last_four("αβγδεζη"), "***δεζη");
    }
}
