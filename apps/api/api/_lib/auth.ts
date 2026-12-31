import { createHash } from "node:crypto";
import { createRemoteJWKSet, jwtVerify, SignJWT } from "jose";
import { z } from "zod";
export const site = "https://personal.ketanrajpal.dev";
const issuer = "https://appleid.apple.com";
const app = "dev.ketanrajpal.personal";
const keys = createRemoteJWKSet(new URL(issuer + "/auth/keys"));
const digest = (text: string) => createHash("sha256").update(text).digest();
const hex = (text: string) => digest(text).toString("hex");
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const owner = () => hash.parse(process.env.PERSONAL_OWNER_SHA256);
const secret = () =>
  Buffer.from(z.string().min(48).parse(process.env.PERSONAL_SESSION_SECRET));

export async function identity(
  token: string,
  audience: string,
  nonce: string,
  code: string | null,
  key = keys,
  expected = owner(),
) {
  const { payload: p } = await jwtVerify(token, key, {
    issuer,
    audience,
    algorithms: ["RS256"],
    maxTokenAge: "10m",
    requiredClaims: ["iat", "exp", "sub", "nonce", "email", "email_verified"],
  });
  if (!nonce || p.nonce !== nonce || p.aud !== audience || !p.sub)
    throw new Error("binding");
  const email = z.string().parse(p.email);
  if (
    (p.email_verified !== true && p.email_verified !== "true") ||
    hex(email.toLowerCase()) !== expected
  )
    throw new Error("denied");
  if (
    audience === app + ".web" &&
    (!code || p.c_hash !== digest(code).subarray(0, 16).toString("base64url"))
  )
    throw new Error("code");
  return hex(p.sub);
}

export async function login(body: unknown) {
  const { proof, token } = z
    .object({ proof: hash, token: z.string() })
    .parse(body);
  const sub = await identity(token, app, hex(proof), null);
  return new SignJWT({ sub, owner: owner() })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer(site)
    .setAudience("native")
    .setIssuedAt()
    .setExpirationTime("24h")
    .sign(secret());
}

export async function authenticate(header: string | undefined) {
  if (!header?.startsWith("Bearer ")) throw new Error("session");
  const { payload } = await jwtVerify(header.slice(7), secret(), {
    issuer: site,
    audience: "native",
    algorithms: ["HS256"],
    requiredClaims: ["exp"],
  });
  if (payload.owner !== owner() || !payload.sub) throw new Error("session");
}
