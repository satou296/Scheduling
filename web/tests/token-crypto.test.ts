import { OAuth2Client } from "google-auth-library";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as callback } from "@/app/api/auth/google/callback/route";
import { GET as start } from "@/app/api/auth/google/start/route";
import { prisma } from "@/lib/db";
import { CALENDAR_SCOPES, getAccessToken } from "@/lib/google-oauth";
import { sign } from "@/lib/session";
import { decryptToken, encryptToken, tokenKeyProblem } from "@/lib/token-crypto";

vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set: () => {}, delete: () => {} }) }));

const OTHER_KEY = "1".repeat(64);
let seq = 0;

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

async function linkedUser(data: { accessToken?: string; refreshToken?: string; tokenExpiresAt?: Date }) {
  return prisma.user.create({
    data: { email: `crypto${++seq}@example.com`, name: "crypto", calendarLinked: true, ...data },
  });
}

describe("encryptToken / decryptToken", () => {
  it("暗号化した値から元のトークンに戻せる。保存する値に元のトークンは含まれず、毎回異なる", () => {
    const a = encryptToken("1//refresh-token");
    expect(a).not.toContain("refresh-token");
    expect(encryptToken("1//refresh-token")).not.toBe(a);
    expect(decryptToken(a)).toBe("1//refresh-token");
  });

  it("書き換えられた値・暗号化していない値・別の鍵の値は null", () => {
    const parts = encryptToken("token").split(".");
    const body = Buffer.from(parts[3], "base64url");
    body[0] ^= 1;
    expect(decryptToken([...parts.slice(0, 3), body.toString("base64url")].join("."))).toBeNull();
    // 認証タグを短くして検査を弱めることはできない
    expect(decryptToken([parts[0], parts[1], parts[2].slice(0, 6), parts[3]].join("."))).toBeNull();
    expect(decryptToken("1//plain-refresh-token")).toBeNull();
    const stored = encryptToken("token");
    vi.stubEnv("TOKEN_ENCRYPTION_KEY", OTHER_KEY);
    expect(decryptToken(stored)).toBeNull();
  });

  it("鍵が未設定・形式違いなら、暗号化せずに保存することはなく例外になる", () => {
    for (const bad of ["", "change-me", "0".repeat(63)]) {
      expect(tokenKeyProblem(bad)).not.toBeNull();
      vi.stubEnv("TOKEN_ENCRYPTION_KEY", bad);
      expect(() => encryptToken("token")).toThrow("TOKEN_ENCRYPTION_KEY");
    }
  });
});

describe("getAccessToken（保存したトークン）", () => {
  it("更新したアクセストークンを暗号化して保存する", async () => {
    const u = await linkedUser({ refreshToken: encryptToken("refresh") });
    vi.spyOn(OAuth2Client.prototype, "getAccessToken").mockImplementation(async function (this: OAuth2Client) {
      expect(this.credentials.refresh_token).toBe("refresh");
      this.credentials.expiry_date = Date.now() + 3600_000;
      return { token: "new-access" };
    } as never);

    expect(await getAccessToken(u.id)).toBe("new-access");
    const after = await prisma.user.findUniqueOrThrow({ where: { id: u.id } });
    expect(after.accessToken).not.toContain("new-access");
    expect(decryptToken(after.accessToken!)).toBe("new-access");
    // 2回目は保存した値を使う
    vi.mocked(OAuth2Client.prototype.getAccessToken).mockClear();
    expect(await getAccessToken(u.id)).toBe("new-access");
    expect(OAuth2Client.prototype.getAccessToken).not.toHaveBeenCalled();
  });

  it("鍵が変わって読めないときは、トークンを消して未連携に戻し、本人に知らせる", async () => {
    const u = await linkedUser({
      accessToken: encryptToken("access"),
      refreshToken: encryptToken("refresh"),
      tokenExpiresAt: new Date(Date.now() + 3600_000),
    });
    vi.stubEnv("TOKEN_ENCRYPTION_KEY", OTHER_KEY);
    expect(await getAccessToken(u.id)).toBeNull();
    expect(await prisma.user.findUniqueOrThrow({ where: { id: u.id } })).toMatchObject({
      calendarLinked: false,
      accessToken: null,
      refreshToken: null,
    });
    expect(await prisma.mailLog.count({ where: { to: u.email, subject: "Googleカレンダーの連携が切れました" } })).toBe(1);
  });

  it("鍵の設定を忘れただけなら、例外を投げず、連携もトークンも残す", async () => {
    const u = await linkedUser({ refreshToken: encryptToken("refresh") });
    vi.stubEnv("TOKEN_ENCRYPTION_KEY", "");
    expect(await getAccessToken(u.id)).toBeNull();
    expect(await prisma.user.findUniqueOrThrow({ where: { id: u.id } })).toMatchObject({
      calendarLinked: true,
      refreshToken: u.refreshToken,
    });
  });
});

describe("Google の連携", () => {
  it("受け取ったトークンを暗号化して保存する", async () => {
    const email = `crypto${++seq}@example.com`;
    vi.spyOn(OAuth2Client.prototype, "getToken").mockResolvedValue({
      tokens: {
        access_token: "plain-access",
        refresh_token: "plain-refresh",
        id_token: "id",
        expiry_date: Date.now() + 3600_000,
        scope: CALENDAR_SCOPES.join(" "),
      },
    } as never);
    vi.spyOn(OAuth2Client.prototype, "verifyIdToken").mockResolvedValue({
      getPayload: () => ({ sub: `sub-${email}`, email, name: "crypto" }),
    } as never);
    const state = Buffer.from(JSON.stringify({ nonce: "n", next: "/settings", calendar: true })).toString("base64url");

    await callback(
      new NextRequest(`http://localhost:3000/api/auth/google/callback?code=c&state=${state}`, {
        headers: { cookie: `oauth_state=${sign(state)}` },
      }),
    );

    const u = await prisma.user.findUniqueOrThrow({ where: { email } });
    expect(u.calendarLinked).toBe(true);
    expect(JSON.stringify(u)).not.toContain("plain-");
    expect(decryptToken(u.accessToken!)).toBe("plain-access");
    expect(decryptToken(u.refreshToken!)).toBe("plain-refresh");
  });

  it("鍵がなければ Google の画面に進まず、直し方を表示するログイン画面へ戻す", async () => {
    vi.stubEnv("GOOGLE_CLIENT_ID", "id");
    vi.stubEnv("GOOGLE_CLIENT_SECRET", "secret");
    const req = () => new NextRequest("http://localhost:3000/api/auth/google/start?calendar=1");
    expect((await start(req())).headers.get("location")).toMatch(/^https:\/\/accounts\.google\.com\//);
    vi.stubEnv("TOKEN_ENCRYPTION_KEY", "");
    expect((await start(req())).headers.get("location")).toBe("http://localhost:3000/login");
  });
});
