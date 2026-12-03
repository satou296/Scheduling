/**
 * 開発環境の .env を用意する。
 *   npm run env:init
 * .env がなければ .env.example から作り、SESSION_SECRET が未設定・初期値（change-me）ならランダムな値を入れる。
 * TOKEN_ENCRYPTION_KEY（Google のトークンの暗号化の鍵）も、空ならランダムな値を入れる。
 * すでに設定済みの値や、API キーなどほかの項目は変更しない。
 */
import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ensureSessionSecret, ensureTokenKey, generateSessionSecret } from "../src/lib/session-secret";

const root = join(__dirname, "..");
const envPath = join(root, ".env");

if (!existsSync(envPath)) {
  copyFileSync(join(root, ".env.example"), envPath);
  console.log(".env.example から .env を作成しました。");
}

const before = readFileSync(envPath, "utf8");
const session = ensureSessionSecret(before, generateSessionSecret());
const token = ensureTokenKey(session.text, generateSessionSecret());
if (token.text !== before) writeFileSync(envPath, token.text);
for (const [name, { changed }] of [["SESSION_SECRET", session], ["TOKEN_ENCRYPTION_KEY", token]] as const) {
  console.log(changed ? `${name} にランダムな値を設定しました。` : `${name} は設定済みです（変更していません）。`);
}
