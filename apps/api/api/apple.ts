import { z } from "zod";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ServerResponse, IncomingHttpHeaders } from "node:http";
import { authenticate, login, site } from "./_lib/auth.js";
import { dropbox } from "./_lib/dropbox.js";
import {
  agenda,
  mergeLegacy,
  storageRequest,
  type Command,
} from "./_lib/storage.js";

type RequestData = {
  headers: IncomingHttpHeaders;
  method: string;
  query: { op: string };
  body: unknown;
};
type Reply = ServerResponse & {
  status(code: number): Reply;
  json(data: unknown): void;
};
const allowed = new Set([
  "index",
  "play",
  "agenda",
  "tasks",
  "meta",
  "speakers",
  "renameSpeakers",
]);
function deny(res: Reply, status: number) {
  res.status(status).json({ error: "Access unavailable" });
}
function revision(response: Response) {
  return JSON.parse(response.headers.get("Dropbox-API-Result")!).rev;
}
async function failure(op: string, response: Response, res: Reply) {
  if (response.status !== 409) return deny(res, 502);
  if (["agenda", "speakers"].includes(op)) {
    const data = z
      .object({
        error: z
          .object({ path: z.object({ ".tag": z.string() }).optional() })
          .optional(),
      })
      .parse(await response.json());
    if (data.error?.path?.[".tag"] === "not_found")
      return res.json(
        op === "agenda" ? { tasks: [], rev: "" } : { names: {}, rev: "" },
      );
  }
  return deny(res, 409);
}
async function send(op: string, response: Response, res: Reply) {
  if (!response.ok) return failure(op, response, res);
  if (op === "index") {
    res.setHeader("X-Revision", revision(response));
    res.setHeader("Content-Type", "application/octet-stream");
    return pipeline(Readable.fromWeb(response.body!), res);
  }
  const data = z.record(z.string(), z.unknown()).parse(await response.json());
  if (op === "speakers")
    return res.json({ names: data.names, rev: revision(response) });
  if (op === "agenda")
    return res.json({ tasks: data.tasks, rev: revision(response) });
  if (op === "play") return res.json({ link: data.link });
  return res.json({ rev: data.rev });
}
async function execute(
  op: string,
  body: unknown,
  command: Command,
  res: Reply,
) {
  if (op === "tasks") {
    const input = agenda.parse(body);
    if (input.rev && input.tasks.some((t) => !t.status)) {
      const old = await dropbox(storageRequest("agenda", {}));
      if (!old.ok) return deny(res, 409);
      const tasks = mergeLegacy(
        input.tasks,
        agenda.parse({
          ...z.record(z.string(), z.unknown()).parse(await old.json()),
          rev: input.rev,
        }).tasks,
      );
      command = storageRequest(op, { rev: input.rev, tasks });
    }
  }
  await send(op, await dropbox(command), res);
}
async function dispatch(op: string, body: unknown, res: Reply) {
  if (op === "session") return res.json({ ok: true });
  if (!allowed.has(op)) return deny(res, 403);
  let command: Command;
  try {
    command = storageRequest(op, body);
  } catch {
    return deny(res, 400);
  }
  try {
    await execute(op, body, command, res);
  } catch {
    if (res.headersSent) res.destroy();
    else deny(res, 502);
  }
}
export default async function handler(req: RequestData, res: Reply) {
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("Referrer-Policy", "no-referrer");
  const {
    headers,
    body,
    query: { op },
  } = req;
  if (
    req.method !== "POST" ||
    !headers["content-type"]?.startsWith("application/json")
  )
    return deny(res, 405);
  if (headers.origin && headers.origin !== site) return deny(res, 403);
  try {
    if (op === "native") return res.json({ session: await login(body) });
    await authenticate(headers.authorization);
  } catch {
    return deny(res, 401);
  }
  return dispatch(op, body, res);
}
