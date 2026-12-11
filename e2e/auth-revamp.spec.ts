import { test, expect } from "@playwright/test";
import { join } from "node:path";

test("server session context is anonymous without the workspace cookie", async ({ request }) => {
  const response = await request.get("/api/session/context");
  expect(response.status()).toBe(200);
  expect(await response.json()).toEqual({ authenticated: false });
});

test("MFA and user administration endpoints fail closed without a workspace session", async ({ request }) => {
  const origin = "http://127.0.0.1:5101";
  const mfa = await request.post("/api/auth/mfa", { headers: { Origin: origin }, data: { action: "begin" } });
  expect(mfa.status()).toBe(401);
  const users = await request.post("/api/admin/users", { headers: { Origin: origin }, data: {} });
  expect(users.status()).toBe(401);
  const expiry = await request.get("/api/btb/admin/expiry");
  expect(expiry.status()).toBe(401);
});

test("login rejects cross-origin requests", async ({ request }) => {
  const response = await request.post("/api/auth/login", {
    headers: { Origin: "https://not-pholo.invalid" }, data: { email: "x@example.test", password: "wrong" },
  });
  expect(response.status()).toBe(403);
});

test("administrator can enroll TOTP and receive ten recovery codes", async ({ page }, testInfo) => {
  let codes: string[] = [];
  await page.route("**/api/auth/mfa", async route => {
    const request = route.request();
    if (request.method() === "GET") return route.fulfill({ json: { required: true, enabled: false, setup: true } });
    const body = request.postDataJSON();
    if (body.action === "begin") return route.fulfill({ json: { secret: "JBSWY3DPEHPK3PXP", uri: "otpauth://totp/Pholo:test?secret=JBSWY3DPEHPK3PXP&issuer=Pholo" } });
    if (body.action === "confirm" && body.code === "123456") {
      codes = Array.from({ length: 10 }, (_, index) => `recovery-${String(index + 1).padStart(2, "0")}`);
      return route.fulfill({ json: { enabled: true, recoveryCodes: codes } });
    }
    return route.fulfill({ status: 400, json: { error: "Invalid request" } });
  });
  await page.goto("/btb/admin/security?setup=1");
  await expect(page.getByRole("img", { name: "Authenticator app setup QR code" })).toBeVisible();
  await page.screenshot({ path: join(testInfo.outputDir, "mfa-enrollment.png"), fullPage: true });
  await page.getByLabel("6-digit test code").fill("123456");
  await page.getByRole("button", { name: "Verify and enable" }).click();
  await expect(page.getByRole("list", { name: "Recovery codes" }).getByRole("listitem")).toHaveCount(10);
  expect(codes).toHaveLength(10);
});
