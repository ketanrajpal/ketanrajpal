import { test } from "vitest";
import assert from "node:assert/strict";
import { generateKeyPair, SignJWT } from "jose";
import { createHash } from "node:crypto";
import handler from "./api/apple.js";
import { identity } from "./api/_lib/auth.js";
import { storageRequest } from "./api/_lib/storage.js";
const { publicKey, privateKey } = await generateKeyPair("RS256");
const hash = (value) => createHash("sha256").update(value).digest();
const email = "owner@example.test",
  owner = hash(email).toString("hex");
const app = "dev.ketanrajpal.personal";
const sign = (changes) =>
  new SignJWT({
    sub: "123",
    email,
    email_verified: true,
    nonce: "nonce",
    iss: "https://appleid.apple.com",
    aud: app,
    ...changes,
  })
    .setIssuedAt()
    .setExpirationTime("5m")
    .setProtectedHeader({ alg: "RS256" })
    .sign(privateKey);
test("Apple token must be authentic, fresh, nonce-bound and match the verified owner", async () => {
  const verify = async (changes) =>
    identity(await sign(changes), app, "nonce", null, publicKey, owner);
  assert.ok(await verify({}));
  for (const changes of [
    { nonce: "different" },
    { email_verified: false },
    { email: "other@example.test" },
    { iss: "wrong" },
    { aud: app + ".web" },
  ])
    await assert.rejects(verify(changes));
  await assert.rejects(
    identity(
      await sign({}),
      app,
      "nonce",
      null,
      (await generateKeyPair("RS256")).publicKey,
      owner,
    ),
  );
});
test("web hybrid login binds the code", async () => {
  const token = await sign({
    aud: app + ".web",
    c_hash: hash("code").subarray(0, 16).toString("base64url"),
  });
  assert.ok(
    await identity(token, app + ".web", "nonce", "code", publicKey, owner),
  );
  await assert.rejects(
    identity(token, app + ".web", "nonce", "other", publicKey, owner),
  );
});
test("storage gateway restricts paths and writes", () => {
  assert.equal(
    storageRequest("save", { items: {}, path: "/other" })[1].path,
    "/Library/personal.json",
  );
  assert.equal(storageRequest("index", {})[1].path, "/Library/pocket.sqlite");
  assert.equal(
    storageRequest("play", {
      path: "/Pocket Recordings/2026/01/Meet/recording.m4a",
    })[0],
    "get_temporary_link",
  );
  for (const path of [
    "/other",
    "/Pocket Recordings/2026/01/../recording.wav",
    "/Library/pocket.sqlite",
  ])
    assert.throws(() => storageRequest("play", { path }));
  assert.throws(() => storageRequest("delete", {}));
});
test("no session means no library access", async () => {
  for (const op of [
    "notes",
    "meta",
    "save",
    "index",
    "play",
    "agenda",
    "tasks",
  ]) {
    const r = {
      setHeader() {},
      status(s) {
        this.code = s;
        return this;
      },
      json() {},
    };
    await handler(
      {
        method: "POST",
        query: { op },
        headers: { "content-type": "application/json" },
      },
      r,
    );
    assert.equal(r.code, 401);
  }
});
test("agenda is isolated and revision protected", () => {
  const task = {
    id: "12345678-1234-1234-abcd-123456789012",
    source: "rec",
    text: "Call Sam",
    done: false,
  };
  const [, args, data] = storageRequest("tasks", {
    rev: "abcdef",
    tasks: [task],
    path: "/other",
  });
  assert.equal(args.path, "/Library/agenda.json");
  assert.equal(args.mode.update, "abcdef");
  assert.equal(args.strict_conflict, true);
  assert.equal(JSON.parse(data).tasks[0].source, "rec");
});
test("validate task details", () => {
  const rich = {
    ...task,
    status: "In progress",
    description: "Details",
    createdAt: "2026-12-29T12:00:00Z",
  };
  const round = (t) =>
    JSON.parse(storageRequest("tasks", { rev: "", tasks: [t] })[2]).tasks[0];
  assert.deepEqual(round(rich), rich);
  assert.throws(() => round({ ...rich, done: true }));
  assert.throws(() => round({ ...rich, status: "invalid" }));
  assert.throws(() => round({ ...rich, createdAt: "invalid" }));
  assert.throws(() => round({ ...rich, description: "x".repeat(4001) }));
  assert.throws(() =>
    storageRequest("tasks", { rev: "", tasks: [task, task] }),
  );
  assert.throws(() => storageRequest("tasks", { rev: "bad!", tasks: [] }));
  assert.throws(() =>
    storageRequest("tasks", { rev: "", tasks: [{ ...task, text: "" }] }),
  );
});
test("speaker aliases are private, revision checked and isolated from the archive", async () => {
  const names = { abc: { "Speaker 1": "Sam" } };
  const [, args, body] = storageRequest("renameSpeakers", {
    names,
    rev: "abcd",
    path: "/other",
  });
  assert.equal(args.path, "/Library/speakers.json");
  assert.equal(args.mode.update, "abcd");
  assert.equal(args.strict_conflict, true);
  assert.deepEqual(JSON.parse(body).names, names);
  assert.throws(() =>
    storageRequest("renameSpeakers", {
      names: { abc: { speaker: "" } },
      rev: "",
    }),
  );
});
test("speaker operations require a session", async () => {
  for (const op of ["speakers", "renameSpeakers"]) {
    const r = {
      setHeader() {},
      status(s) {
        this.code = s;
        return this;
      },
      json() {},
    };
    await handler(
      {
        method: "POST",
        query: { op },
        headers: { "content-type": "application/json" },
      },
      r,
    );
    assert.equal(r.code, 401);
  }
});
test("retired web login and cookie sessions cannot open the library", async () => {
  for (const [method, op, expected] of [
    ["GET", "start", 405],
    ["POST", "agenda", 401],
  ]) {
    const res = {
      setHeader() {},
      status(s) {
        this.code = s;
        return this;
      },
      json() {},
    };
    await handler(
      {
        method,
        query: { op },
        headers: { "content-type": "application/json" },
        cookies: { "__Host-session": "retired" },
      },
      res,
    );
    assert.equal(res.code, expected);
  }
});

import { vi, beforeAll } from "vitest";
import { PassThrough } from "node:stream";
import { mergeLegacy } from "./api/_lib/storage.js";
vi.mock("jose", async (original) => ({
  ...(await original()),
  createRemoteJWKSet: () => async () => publicKey,
}));
let authorization;
const network = vi.fn();
const task = {
  id: "12345678-1234-1234-abcd-123456789012",
  source: "rec",
  text: "Call Sam",
  done: false,
};
async function request(op, body = {}, headers = {}, sent = false) {
  const requestHeaders = {
    "content-type": "application/json",
    authorization,
    ...headers,
  };
  const res = mockResponse(sent);
  await handler(
    {
      query: { op },
      body,
      method: "POST",
      headers: requestHeaders,
    },
    res,
  );
  return res;
}
beforeAll(async () => {
  for (const key of [
    "DROPBOX_APP_KEY",
    "DROPBOX_APP_SECRET",
    "DROPBOX_REFRESH_TOKEN",
    "PERSONAL_SESSION_SECRET",
  ])
    vi.stubEnv(key, "a".repeat(64));
  vi.stubEnv("PERSONAL_OWNER_SHA256", owner);
  vi.stubGlobal("fetch", network);
  const proof = "a".repeat(64);
  const token = await sign({
    nonce: hash(proof).toString("hex"),
    email_verified: "true",
  });
  const login = await request("native", { token, proof });
  assert.ok(login.value.session);
  authorization = "Bearer " + login.value.session;
});
function reply(data, status = 200) {
  network.mockResolvedValueOnce(
    Response.json(data, {
      status,
      headers: { "Dropbox-API-Result": '{"rev":"abc"}' },
    }),
  );
}
test("session boundaries", async () => {
  assert.deepEqual((await request("session")).value, { ok: true });
  assert.equal(
    (await request("session", {}, { origin: "https://example.org" })).code,
    403,
  );
  assert.equal((await request("save")).code, 403);
  assert.equal((await request("native")).code, 401);
  assert.equal((await request("tasks")).code, 400);
  vi.stubEnv("PERSONAL_OWNER_SHA256", "f".repeat(64));
  assert.equal((await request("session")).code, 401);
  vi.stubEnv("PERSONAL_OWNER_SHA256", owner);
  assert.equal(storageRequest("notes", {})[0], "download");
  assert.equal(
    storageRequest("save", { items: {}, rev: "aaa" })[1].mode.update,
    "aaa",
  );
});
test("refresh, expiry and upstream failures", async () => {
  reply({}, 401);
  assert.equal((await request("meta")).code, 502);
  reply({ access_token: "fake", expires_in: 3600 });
  reply({}, 401);
  assert.equal((await request("meta")).code, 502);
  reply({ access_token: "new", expires_in: 3600 });
  reply({ rev: "new" });
  assert.deepEqual((await request("meta")).value, { rev: "new" });
  network.mockRejectedValueOnce(new Error("interrupted"));
  assert.ok((await request("index", {}, {}, true)).destroyed);
});
test("storage projections and missing collections", async () => {
  for (const [op, data] of [
    ["speakers", { names: {} }],
    ["agenda", { tasks: [] }],
  ]) {
    reply(data);
    assert.deepEqual((await request(op)).value, { ...data, rev: "abc" });
    reply({ error: { path: { ".tag": "not_found" } } }, 409);
    assert.deepEqual((await request(op)).value, { ...data, rev: "" });
    reply({}, 409);
    assert.equal((await request(op)).code, 409);
  }
  reply({ link: "temporary", secret: "hidden" });
  assert.deepEqual(
    (
      await request("play", {
        path: "/Pocket Recordings/Undated/Meet/recording.wav",
      })
    ).value,
    { link: "temporary" },
  );
  reply({ test: true });
  const index = await request("index");
  assert.equal(index.headers["X-Revision"], "abc");
  assert.equal(index.read().toString(), '{"test":true}');
});
test("legacy writes and conflicts", async () => {
  const input = { tasks: [task], rev: "ab" };
  reply({}, 409);
  assert.equal((await request("tasks", input)).code, 409);
  reply({ tasks: [{ ...task, description: "details" }] });
  reply({ rev: "cc" });
  assert.deepEqual((await request("tasks", input)).value, { rev: "cc" });
  assert.equal(
    JSON.parse(network.mock.lastCall[1].body).tasks[0].description,
    "details",
  );
  reply({}, 409);
  assert.equal((await request("tasks", { tasks: [], rev: "" })).code, 409);
  reply({ rev: "bbb" });
  assert.equal(
    (await request("renameSpeakers", { names: {}, rev: "" })).value.rev,
    "bbb",
  );
});
test("preserve task state on legacy edits", () => {
  const done = { ...task, done: true };
  assert.ok(mergeLegacy([done], [task])[0].completedAt);
  assert.equal(mergeLegacy([task], [done])[0].status, "Not started");
  assert.ok(mergeLegacy([task], [])[0].createdAt);
  const rich = { ...task, status: "In progress" };
  assert.equal(mergeLegacy([rich], [])[0], rich);
});
test("legacy completed tasks retain their date", () => {
  const completedAt = "2026-01-01T00:00:00Z";
  const [, , content] = storageRequest("tasks", {
    rev: "",
    tasks: [{ ...task, done: true, completedAt }],
  });
  assert.equal(JSON.parse(content).tasks[0].completedAt, completedAt);
  assert.equal(JSON.parse(content).tasks[0].status, "Completed");
});

function mockResponse(sent) {
  return Object.assign(new PassThrough(), {
    code: 200,
    headersSent: sent,
    headers: {},
    setHeader(k, v) {
      this.headers[k] = v;
    },
    status(s) {
      this.code = s;
      return this;
    },
    json(value) {
      this.value = value;
    },
  });
}
test("configured archive roots accept trailing slashes", () => {
  vi.stubEnv("DROPBOX_ROOT", "/Archive///");
  const path = "/Archive/Undated/Test/recording.wav";
  assert.equal(storageRequest("play", { path })[1].path, path);
  delete process.env.DROPBOX_ROOT;
});
