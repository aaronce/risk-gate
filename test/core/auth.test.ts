import { constantTimeEqual, isAuthorized } from "../../src/service/auth.ts";

const req = (h?: string) => new Request("https://x.test/v1/latest", { headers: h ? { authorization: h } : {} });

describe("bearer auth", () => {
  it("compares in constant time over digests: equal, different, different length, unicode, empty", async () => {
    expect(await constantTimeEqual("s3cret-token", "s3cret-token")).toBe(true);
    expect(await constantTimeEqual("s3cret-token", "s3cret-tokeN")).toBe(false);
    expect(await constantTimeEqual("s3cret-token", "s3cret-token-longer")).toBe(false);
    expect(await constantTimeEqual("", "x")).toBe(false);
    expect(await constantTimeEqual("tökën", "tökën")).toBe(true);
  });

  it("accepts only 'Bearer <token>' with the right token", async () => {
    expect(await isAuthorized(req("Bearer abc"), "abc")).toBe(true);
    expect(await isAuthorized(req("bearer abc"), "abc")).toBe(true);
    expect(await isAuthorized(req("Bearer abd"), "abc")).toBe(false);
    expect(await isAuthorized(req("Basic abc"), "abc")).toBe(false);
    expect(await isAuthorized(req("abc"), "abc")).toBe(false);
    expect(await isAuthorized(req(), "abc")).toBe(false);
  });

  it("an unset or empty secret never authorises anything (fail closed)", async () => {
    expect(await isAuthorized(req("Bearer "), "")).toBe(false);
    expect(await isAuthorized(req("Bearer undefined"), undefined)).toBe(false);
    expect(await isAuthorized(req("Bearer "), undefined)).toBe(false);
  });
});
