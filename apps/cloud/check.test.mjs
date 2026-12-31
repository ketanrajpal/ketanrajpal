import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { project } from "./import.mjs";
import { stage } from "./snapshot.ts";
import { PrismaClient } from "./generated/importer/index.js";
import { PrismaLibSql } from "@prisma/adapter-libsql";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "prisma-test-"));
  const path = join(dir, "local.sqlite");
  const sql = new DatabaseSync(path);
  const db = new PrismaClient({
    adapter: new PrismaLibSql({ url: "file:" + path }),
  });
  t.after(async () => {
    await db.$disconnect();
    rmSync(dir, { recursive: true, force: true });
  });
  t.after(() => sql.close());
  sql.exec(
    readFileSync(new URL("./migrations/0001.sql", import.meta.url), "utf8"),
  );
  sql.exec(
    "CREATE TABLE records AS SELECT 'abc' id,'Title' title,'2026' recorded,60 duration,'path' audio,'Summary' summary,'[]' segments,'v' stamp",
  );
  const data = project(
    sql,
    { tasks: [{ id: "a", text: "Call", done: true }] },
    { names: { abc: { one: "Sam" } } },
  );
  return { sql, db, data };
}
test("legacy tasks, speakers, timestamps, duplicate imports and conflicts", async (t) => {
  const { sql, db, data } = fixture(t);
  const query = (s, p = []) => sql.prepare(s).all(...p);
  await stage(data, db);
  await stage(data, db);
  assert.equal(query("SELECT * FROM AgendaTask")[0].status, "Completed");
  assert.equal(query("SELECT * FROM Speaker")[0].name, "Sam");
  assert.equal(query("SELECT * FROM Conversation").length, 1);
  await db.speaker.create({
    data: { conversationId: "extra", label: "test", name: "Test" },
  });
  await assert.rejects(stage(data, db), /Count mismatch/);
  await db.speaker.deleteMany();
  await assert.rejects(stage(data, db), /Content mismatch/);
  await db.speaker.create({ data: data.Speaker[0] });
  sql.exec("UPDATE Conversation SET title='changed'");
  await assert.rejects(stage(data, db), /Content mismatch/);
  data.AgendaTask = [];
  await assert.rejects(stage(data, db), /another snapshot/);
});
