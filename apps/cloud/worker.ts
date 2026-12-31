import { PrismaClient } from "./generated/client/client";
import { PrismaD1 } from "@prisma/adapter-d1";

// Internal service only. Never expose rows or allow writes over HTTP.
export default {
  async fetch(request: Request, env: { DB: D1Database }) {
    if (request.method !== "GET" || new URL(request.url).pathname !== "/ready")
      return new Response(null, { status: 404 });
    const db = new PrismaClient({ adapter: new PrismaD1(env.DB) });
    try {
      const snapshot = await db.importState.findUnique({
        where: { id: "snapshot" },
      });
      return new Response(null, {
        status: snapshot ? 204 : 503,
        headers: { "Cache-Control": "no-store" },
      });
    } finally {
      await db.$disconnect();
    }
  },
};
