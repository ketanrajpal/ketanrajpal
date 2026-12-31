import { z } from "zod";
import type { Command } from "./storage.js";
let token = "";
let expiry = 0;
async function access() {
  if (Date.now() < expiry) return token;
  const env = process.env;
  const body = new URLSearchParams({
    grant_type: "refresh_token",
    client_id: z.string().min(1).parse(env.DROPBOX_APP_KEY),
    client_secret: z.string().min(1).parse(env.DROPBOX_APP_SECRET),
    refresh_token: z.string().min(1).parse(env.DROPBOX_REFRESH_TOKEN),
  });
  const response = await fetch("https://api.dropboxapi.com/oauth2/token", {
    method: "POST",
    redirect: "error",
    body,
  });
  if (!response.ok) throw new Error("storage");
  const data = z
    .object({ access_token: z.string().min(1), expires_in: z.number() })
    .parse(await response.json());
  token = data.access_token;
  expiry = Date.now() + Math.max(0, data.expires_in - 120) * 1000;
  return token;
}
export async function dropbox([route, args, content]: Command) {
  const binary = route === "download" || route === "upload";
  const headers: Record<string, string> = {
    Authorization: "Bearer " + (await access()),
  };
  if (binary) headers["Dropbox-API-Arg"] = JSON.stringify(args);
  if (route !== "download")
    headers["Content-Type"] = binary
      ? "application/octet-stream"
      : "application/json";
  const host = binary ? "content" : "api";
  const response = await fetch(
    "https://" + host + ".dropboxapi.com/2/files/" + route,
    {
      method: "POST",
      redirect: "error",
      headers,
      body: binary ? content : JSON.stringify(args),
    },
  );
  if (response.status === 401) expiry = 0;
  return response;
}
