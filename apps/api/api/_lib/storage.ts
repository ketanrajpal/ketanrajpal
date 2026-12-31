import { z } from "zod";
const rev = z.string().regex(/^[0-9a-f]{0,64}$/i);
const date = z
  .string()
  .max(30)
  .refine((value) => Number.isFinite(Date.parse(value)))
  .nullish();
const task = z
  .object({
    id: z.string().regex(/^[a-f0-9-]{36}$/i),
    text: z.string().max(2000).regex(/\S/),
    source: z.string().max(256),
    done: z.boolean(),
    description: z.string().max(4000).optional(),
    status: z.enum(["Not started", "In progress", "Completed"]).optional(),
    createdAt: date,
    completedAt: date,
  })
  .refine(
    (t) => t.status === undefined || t.done === (t.status === "Completed"),
  );
export const agenda = z.object({
  rev,
  tasks: z
    .array(task)
    .max(2000)
    .refine((rows) => new Set(rows.map((t) => t.id)).size === rows.length),
});
type Task = z.infer<typeof task>;
const label = (max: number) =>
  z
    .string()
    .max(max)
    .regex(/\S/)
    .regex(/^[^\x00-\x1f]+$/)
    .refine((s) => !["__proto__", "constructor", "prototype"].includes(s));
const speakers = z.object({
  rev,
  names: z.record(label(256), z.record(label(256), label(80))),
});
const index = "/Library/pocket.sqlite";
const tasks = "/Library/agenda.json";
const names = "/Library/speakers.json";
const notes = "/Library/personal.json";
export type Command = [
  "download" | "upload" | "get_metadata" | "get_temporary_link",
  { path: string; [key: string]: unknown },
  string?,
];

function upload(path: string, revision: string, values: object): Command {
  const mode = revision ? { ".tag": "update", update: revision } : "add";
  return [
    "upload",
    { path, mode, strict_conflict: true, autorename: false, mute: true },
    JSON.stringify({ version: 1, ...values }),
  ];
}
function normalize(t: Task) {
  return {
    ...t,
    description: t.description ?? "",
    status: t.status ?? (t.done ? "Completed" : "Not started"),
    completedAt: t.done ? t.completedAt : undefined,
  };
}
export function mergeLegacy(current: Task[], previous: Task[]) {
  const byId = new Map(previous.map((t) => [t.id, t]));
  const now = new Date().toISOString();
  return current.map((t) => {
    if (t.status) return t;
    const old = byId.get(t.id);
    if (!old) return { ...t, createdAt: now };
    if (old.done === t.done) return { ...old, ...t };
    return {
      ...old,
      ...t,
      status: t.done ? "Completed" : "Not started",
      completedAt: t.done ? now : undefined,
    };
  });
}
function audio(body: unknown): Command {
  const folder = process.env.DROPBOX_ROOT || "/Pocket Recordings";
  let end = folder.length;
  while (folder[end - 1] === "/") end--;
  const root = folder.slice(0, end) + "/";
  const { path } = z
    .object({
      path: z
        .string()
        .startsWith(root)
        .regex(/^[^\\\x00-\x1f]+$/),
    })
    .parse(body);
  const relative = path.slice(root.length);
  if (
    !/^(?:\d{4}\/\d{2}|Undated)\/(?!\.{1,2}\/)[^/]+\/recording\.[a-z0-9]+$/i.test(
      relative,
    )
  )
    throw new Error("path");
  return ["get_temporary_link", { path }];
}
export function storageRequest(op: string, body: unknown): Command {
  switch (op) {
    case "index":
      return ["download", { path: index }];
    case "meta":
      return ["get_metadata", { path: index }];
    case "agenda":
      return ["download", { path: tasks }];
    case "speakers":
      return ["download", { path: names }];
    case "notes":
      return ["download", { path: notes }];
    case "play":
      return audio(body);
    case "tasks": {
      const input = agenda.parse(body);
      return upload(tasks, input.rev, { tasks: input.tasks.map(normalize) });
    }
    case "renameSpeakers": {
      const input = speakers.parse(body);
      return upload(names, input.rev, { names: input.names });
    }
    case "save": {
      return saveNotes(body);
    }
    default:
      throw new Error("operation");
  }
}

function saveNotes(body: unknown): Command {
  const input = z
    .object({
      rev: rev.optional(),
      items: z.record(z.string(), z.unknown()),
    })
    .parse(body);
  return upload(notes, input.rev ?? "", { items: input.items });
}
