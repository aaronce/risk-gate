// Bearer-token auth with a constant-time comparison. Both sides are hashed first so the compare runs over equal-length digests and the
// token's length is not leaked either.
async function digest(s: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
}

export async function constantTimeEqual(a: string, b: string): Promise<boolean> {
  const [da, db] = await Promise.all([digest(a), digest(b)]);
  let diff = da.length ^ db.length;
  for (let i = 0; i < da.length; i++) diff |= da[i] ^ (db[i] ?? 0);
  return diff === 0;
}

/** true when the request carries `Authorization: Bearer <expected>`; false (never throws) otherwise, including when `expected` is empty. */
export async function isAuthorized(req: Request, expected: string | undefined): Promise<boolean> {
  if (!expected) return false;
  const h = req.headers.get("authorization") ?? "";
  const m = /^Bearer\s+(.+)$/i.exec(h);
  if (!m) return false;
  return constantTimeEqual(m[1].trim(), expected);
}
