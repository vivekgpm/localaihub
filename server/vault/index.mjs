/**
 * Local encrypted key vault for Local Web App mode.
 *
 * Encrypts secrets at rest using AES-256-GCM in `<dataDir>/vault.enc.json`
 * with a local random key (`<dataDir>/.vault.key`, mode 0600).
 *
 * Honest limit: in Local Web App mode without Electron/Tauri, the master key
 * sits on disk beside the vault (protected by OS user file permissions).
 * When packaged later with Electron (`safeStorage`/DPAPI) or Tauri (`keyring`),
 * this module is the single file to swap for OS keychain storage.
 *
 * Rule (Spec §8.1): never return full keys to the UI — only `lastFour()`.
 */

import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export class LocalVault {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.keyPath = join(dataDir, ".vault.key");
    this.vaultPath = join(dataDir, "vault.enc.json");
    this.memoryOnly = dataDir === ":memory:";
    this.memKey = randomBytes(32);
    this.memStore = new Map();
  }

  static lastFour(secret) {
    const chars = Array.from(secret);
    if (chars.length <= 4) {
      return "*".repeat(chars.length);
    }
    return "*".repeat(chars.length - 4) + chars.slice(-4).join("");
  }

  getMasterKey() {
    if (this.memoryOnly) return this.memKey;
    mkdirSync(this.dataDir, { recursive: true });
    if (existsSync(this.keyPath)) {
      const hex = readFileSync(this.keyPath, "utf-8").trim();
      return Buffer.from(hex, "hex");
    }
    const key = randomBytes(32);
    writeFileSync(this.keyPath, key.toString("hex"), { encoding: "utf-8", mode: 0o600 });
    return key;
  }

  readAll() {
    if (this.memoryOnly) return Object.fromEntries(this.memStore.entries());
    if (!existsSync(this.vaultPath)) return {};
    const envelope = JSON.parse(readFileSync(this.vaultPath, "utf-8"));
    const key = this.getMasterKey();
    const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(envelope.iv, "hex"));
    decipher.setAuthTag(Buffer.from(envelope.tag, "hex"));
    const plain = Buffer.concat([
      decipher.update(Buffer.from(envelope.data, "hex")),
      decipher.final(),
    ]);
    return JSON.parse(plain.toString("utf-8"));
  }

  writeAll(obj) {
    if (this.memoryOnly) {
      this.memStore = new Map(Object.entries(obj));
      return;
    }
    mkdirSync(this.dataDir, { recursive: true });
    const key = this.getMasterKey();
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    const plain = Buffer.from(JSON.stringify(obj), "utf-8");
    const encrypted = Buffer.concat([cipher.update(plain), cipher.final()]);
    const tag = cipher.getAuthTag();
    writeFileSync(
      this.vaultPath,
      JSON.stringify(
        {
          v: 1,
          iv: iv.toString("hex"),
          tag: tag.toString("hex"),
          data: encrypted.toString("hex"),
        },
        null,
        2
      ),
      { encoding: "utf-8", mode: 0o600 }
    );
  }

  store(keyId, secret) {
    const all = this.readAll();
    all[keyId] = secret;
    this.writeAll(all);
  }

  retrieve(keyId) {
    const all = this.readAll();
    if (!(keyId in all)) {
      throw new Error(`No key stored under '${keyId}'`);
    }
    return all[keyId];
  }

  delete(keyId) {
    const all = this.readAll();
    delete all[keyId];
    this.writeAll(all);
  }

  listMaskedKeys() {
    const all = this.readAll();
    return Object.entries(all).map(([keyId, secret]) => ({
      key_id: keyId,
      last_four: LocalVault.lastFour(secret),
    }));
  }
}
