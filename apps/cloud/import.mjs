import { DatabaseSync } from "node:sqlite";
import { PrismaClient } from "./generated/importer/index.js";
import { PrismaD1Http } from "@prisma/adapter-d1";
import { stage } from "./snapshot.ts";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Dropbox, request } from "../sync/clients.mjs";

function recordings(sql) {
  if (sql.prepare("PRAGMA quick_check").get().quick_check !== "ok")
    throw new Error("Invalid snapshot");
  const conversations = sql
    .prepare("SELECT * FROM records ORDER BY id")
    .all()
    .map((r) => ({
      id: r.id,
      title: r.title,
      recorded: r.recorded,
      duration: r.duration,
      audioPath: r.audio,
      summary: r.summary,
      segmentsJson: r.segments,
      suggestionsJson: r.suggestions ?? null,
      sourceStamp: r.stamp,
    }));
  if (
    !conversations.length ||
    conversations.some((r) => !Array.isArray(JSON.parse(r.segmentsJson)))
  )
    throw new Error("Invalid archive");
  return conversations;
}
export function project(sql, agenda, speakers) {
  const conversations = recordings(sql);
  const tasks = agenda.tasks.map((t, position) => ({
    id: t.id,
    title: t.text,
    description: t.description ?? "",
    status: t.status ?? (t.done ? "Completed" : "Not started"),
    source: t.source || null,
    createdAt: t.createdAt ?? null,
    completedAt: t.completedAt ?? null,
    position,
  }));
  const names = Object.entries(speakers.names).flatMap(
    ([conversationId, labels]) =>
      Object.entries(labels).map(([label, name]) => ({
        conversationId,
        label,
        name,
      })),
  );
  return { Conversation: conversations, AgendaTask: tasks, Speaker: names };
}

async function main() {
  const { CLOUDFLARE_ACCOUNT_ID: account, CLOUDFLARE_API_TOKEN: token } =
    process.env;
  if (!token || !/^[a-f0-9]{32}$/.test(account))
    throw new Error("Missing credentials");
  const dir = await mkdtemp(join(tmpdir(), "personal-stage-"));
  try {
    const tables = await loadSnapshot(dir);
    const target = await prepareDatabase(account, token);
    await populate(target.uuid, account, token, tables);
    const cfg = JSON.parse(await readFile("wrangler.jsonc", "utf8"));
    cfg.d1_databases[0].database_id = target.uuid;
    await writeFile("staging.json", JSON.stringify(cfg));
    console.log("Staging snapshot verified");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
async function populate(id, account, token, tables) {
  const adapter = new PrismaD1Http({
    CLOUDFLARE_ACCOUNT_ID: account,
    CLOUDFLARE_DATABASE_ID: id,
    CLOUDFLARE_D1_TOKEN: token,
  });
  const db = new PrismaClient({ adapter });
  try {
    await stage(tables, db);
  } finally {
    await db.$disconnect();
  }
}
async function download(db, dir) {
  const path = "/Library/pocket.sqlite";
  const meta = await db.lookup(path);
  if (!meta?.rev || meta.size > 80_000_000) throw new Error("Snapshot size");
  const res = await request(
    "Dropbox",
    "https://content.dropboxapi.com/2/files/download",
    {
      method: "POST",
      redirect: "error",
      headers: {
        Authorization: "Bearer " + db.token,
        "Dropbox-API-Arg": JSON.stringify({ path: "rev:" + meta.rev }),
      },
    },
    db.options,
  );
  const file = join(dir, "snapshot.sqlite");
  await writeFile(file, new Uint8Array(await res.arrayBuffer()), {
    mode: 0o600,
  });
  return file;
}
async function loadSnapshot(dir) {
  const db = await Dropbox.connect(process.env);
  const file = await download(db, dir);
  const sql = new DatabaseSync(file, { readOnly: true });
  let tables;
  try {
    sql.exec("PRAGMA trusted_schema=OFF");
    tables = project(
      sql,
      (await db.readJSON("/Library/agenda.json")) ?? { tasks: [] },
      (await db.readJSON("/Library/speakers.json")) ?? { names: {} },
    );
  } finally {
    sql.close();
  }
  if (
    JSON.stringify(tables).length > 80_000_000 ||
    Object.values(tables).some(
      (rows) =>
        rows.length > 3000 ||
        rows.some((r) => Buffer.byteLength(JSON.stringify(r)) > 1_800_000),
    )
  )
    throw new Error("Free staging safety limit");
  return tables;
}
function cloudApi(account, token) {
  return async function api(suffix, body) {
    const r = await fetch(
      "https://api.cloudflare.com/client/v4/accounts/" +
        account +
        "/d1/database" +
        suffix,
      {
        method: body ? "POST" : "GET",
        redirect: "error",
        headers: {
          Authorization: "Bearer " + token,
          "Content-Type": "application/json",
        },
        body: body && JSON.stringify(body),
      },
    );
    const reply = await r.json();
    if (!r.ok || !reply.success) throw new Error("D1 request failed");
    return reply.result;
  };
}
async function prepareDatabase(account, token) {
  const api = cloudApi(account, token);
  const name = "personal-staging";
  const target =
    (await api("?name=" + name)).find((d) => d.name === name) ??
    (await api("", { name, primary_location_hint: "weur" }));
  if (target.name !== name || !target.uuid) throw new Error("Wrong database");
  const query = async (sql, params = []) => {
    const [r] = await api("/" + target.uuid + "/query", { sql, params });
    if (!r?.success) throw new Error("SQL failure");
    return r.results;
  };
  const schema = await readFile(
    new URL("./migrations/0001.sql", import.meta.url),
    "utf8",
  );
  for (const stmt of schema
    .replace(/^--.*$/gm, "")
    .split(";")
    .filter((x) => x.trim()))
    await query(
      stmt.replace(/CREATE (TABLE|INDEX) /, "CREATE $1 IF NOT EXISTS "),
    );
  return target;
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    await main();
  } catch {
    console.error(
      "Staging stopped. Check permissions, input limits and snapshot consistency.",
    );
    process.exitCode = 1;
  }
}
