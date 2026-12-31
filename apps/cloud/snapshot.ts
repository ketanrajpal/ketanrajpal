import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type {
  PrismaClient,
  Conversation,
  AgendaTask,
  Speaker,
} from "./generated/importer/index.js";

type Snapshot = {
  Conversation: Conversation[];
  AgendaTask: AgendaTask[];
  Speaker: Speaker[];
};
type Row = Conversation | AgendaTask | Speaker;

async function verify<T extends Row>(
  rows: T[],
  sealed: boolean,
  count: () => Promise<number>,
  lookup: (row: T) => Promise<T | null>,
  insert: (row: T) => Promise<T>,
) {
  for (const row of rows) {
    let stored = await lookup(row);
    if (!stored && !sealed) {
      await insert(row);
      stored = await lookup(row);
    }
    if (!isDeepStrictEqual(stored, row)) throw new Error("Content mismatch");
  }
  if ((await count()) !== rows.length) throw new Error("Count mismatch");
}

async function verifyTables(
  db: PrismaClient,
  tables: Snapshot,
  sealed: boolean,
) {
  await verify(
    tables.Conversation,
    sealed,
    () => db.conversation.count(),
    ({ id }) => db.conversation.findUnique({ where: { id } }),
    (data) => db.conversation.create({ data }),
  );
  await verify(
    tables.AgendaTask,
    sealed,
    () => db.agendaTask.count(),
    ({ id }) => db.agendaTask.findUnique({ where: { id } }),
    (data) => db.agendaTask.create({ data }),
  );
  await verify(
    tables.Speaker,
    sealed,
    () => db.speaker.count(),
    ({ conversationId, label }) =>
      db.speaker.findUnique({
        where: { conversationId_label: { conversationId, label } },
      }),
    (data) => db.speaker.create({ data }),
  );
}

// A partial import can resume. A verified snapshot must never be overwritten.
export async function stage(tables: Snapshot, db: PrismaClient) {
  const digest = createHash("sha256")
    .update(JSON.stringify(tables))
    .digest("hex");
  const id = "snapshot";
  const previous = await db.importState.findUnique({ where: { id } });
  if (previous && previous.digest !== digest)
    throw new Error("Staging already contains another snapshot");
  await verifyTables(db, tables, Boolean(previous));
  if (!previous)
    await db.importState.create({
      data: { id, digest, verifiedAt: new Date().toISOString() },
    });
}
