// Google のトークンを DB に保存するときの暗号化（AES-256-GCM）。
// DB のファイルやバックアップだけが漏れても、友人のカレンダーにアクセスできないようにする。
// 鍵は DB と分けて環境変数 TOKEN_ENCRYPTION_KEY に置く（SESSION_SECRET とは別。片方だけを変えられるようにするため）。
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/** 保存形式の版。方式や鍵の扱いを変えるときに、古い値と見分けるため */
const VERSION = "v1";
const IV_BYTES = 12;
const TAG_BYTES = 16;

export const TOKEN_KEY_FIX =
  "web/ で `npm run env:init` を実行するか、web/.env の TOKEN_ENCRYPTION_KEY に `openssl rand -hex 32` で作った値を設定してください。";

/** 設定に問題があればその内容を返す。問題なければ null */
export function tokenKeyProblem(value: string | undefined): string | null {
  if (!value) return "TOKEN_ENCRYPTION_KEY が設定されていません。";
  if (!/^[0-9a-f]{64}$/i.test(value)) return "TOKEN_ENCRYPTION_KEY は64文字の16進数で設定してください。";
  return null;
}

function key(): Buffer {
  const value = process.env.TOKEN_ENCRYPTION_KEY;
  const problem = tokenKeyProblem(value);
  if (problem || !value) throw new Error(`${problem} ${TOKEN_KEY_FIX}`);
  return Buffer.from(value, "hex");
}

/** トークンを暗号化し、DB に保存する文字列にする */
export function encryptToken(token: string): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key(), iv, { authTagLength: TAG_BYTES });
  const body = Buffer.concat([cipher.update(token, "utf8"), cipher.final()]);
  return [VERSION, iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), body.toString("base64url")].join(".");
}

/**
 * DB に保存した文字列からトークンを取り出す。
 * 鍵が変わった、値が壊れている、暗号化する前の形式のまま、のいずれかなら null。
 * 鍵の設定そのものに問題があるときは例外を投げる（設定を直せば読めるので、トークンを消してはいけない）
 */
export function decryptToken(stored: string): string | null {
  const k = key();
  const [version, iv, tag, body, ...rest] = stored.split(".");
  if (version !== VERSION || !iv || !tag || !body || rest.length > 0) return null;
  try {
    const decipher = createDecipheriv("aes-256-gcm", k, Buffer.from(iv, "base64url"), { authTagLength: TAG_BYTES });
    decipher.setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([decipher.update(Buffer.from(body, "base64url")), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}
