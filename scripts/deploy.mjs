import { readFile, realpath, appendFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";

const name = "pocket-library-kr",
  project = process.env.PERSONAL_API_PROJECT_ID;
const team = process.env.PERSONAL_API_TEAM_ID;
const live = "https://pocket-library-kr.vercel.app";
// Explicit public assets only. Do not recursively upload web/ or the repository.
const assets = ["sw.js", "vercel.json"];
export async function bundle() {
  const files = [];
  for (const file of assets) {
    const path = resolve("web", file);
    if ((await realpath(path)) !== path)
      throw new Error("Refusing symlink: " + file);
    const bytes = await readFile(path);
    if (!bytes.length) throw new Error("Empty asset: " + file);
    if (file.endsWith(".json"))
      JSON.parse(bytes);
    files.push({ file, encoding: "base64", data: bytes.toString("base64") });
  }
  for (const file of [
    "package.json",
    "package-lock.json",
    "api/apple.js",
    "api/_lib/auth.js",
    "api/_lib/storage.js",
    "api/_lib/dropbox.js",
  ]) {
    const path = resolve("apps/api", file.endsWith(".js") ? "dist" : ".", file);
    if ((await realpath(path)) !== path) throw new Error("Unsafe server path");
    files.push({
      file,
      encoding: "base64",
      data: (await readFile(path)).toString("base64"),
    });
  }
  return files;
}
export async function deploy(files, token, send = fetch, wait = sleep) {
  const owner = process.env.PERSONAL_OWNER_SHA256;
  if (
    !/^prj_[a-zA-Z0-9]+$/.test(project || "") ||
    !/^team_[a-zA-Z0-9]+$/.test(team || "") ||
    !/^[a-f0-9]{64}$/.test(owner || "")
  )
    throw new Error("Missing API deployment configuration");
  const apiFile = files.find((f) => f.file === "api/_lib/auth.js");
  const source = Buffer.from(apiFile.data, "base64").toString();
  if (!source.includes("process.env.PERSONAL_OWNER_SHA256"))
    throw new Error("Unexpected API configuration");
  apiFile.data = Buffer.from(
    source.replace("process.env.PERSONAL_OWNER_SHA256", JSON.stringify(owner)),
  ).toString("base64");
  if (!token)
    throw new Error(
      "Add VERCEL_TOKEN in GitHub repository Actions secrets, then run Deploy Pocket Library again.",
    );
  const api = client(token, send);
  const created = await api("/v13/deployments", {
    name,
    project,
    target: "production",
    files,
  });
  if (!/^dpl_[A-Za-z0-9]+$/.test(created.id))
    throw new Error("No deployment ID");
  return verifyDeployment(created, api, send, files, wait);
}
async function verifyDeployment(created, api, send, files, wait) {
  for (let attempt = 0; attempt < 60; attempt++) {
    const d = await api("/v13/deployments/" + encodeURIComponent(created.id));
    if (["ERROR", "CANCELED"].includes(d.readyState))
      throw new Error("Deployment " + d.readyState);
    if (d.readyState === "READY") {
      const res = await send(live + "/sw.js", {
        redirect: "error",
        cache: "no-store",
        signal: AbortSignal.timeout(15000),
      });
      if (
        res.ok &&
        Buffer.from(await res.arrayBuffer()).toString("base64") ===
          files.find((f) => f.file === "sw.js").data &&
        d.alias?.includes(new URL(live).hostname)
      )
        return created.id;
    }
    await wait(5000);
  }
  throw new Error(
    "Production verification timed out. Check Vercel before retrying.",
  );
}
async function main() {
  const files = await bundle();
  console.log("Validated", files.length, "deployment files");
  if (process.argv.includes("--check")) return;
  const id = await deploy(files, process.env.VERCEL_TOKEN?.trim());
  console.log("Verified production deployment");
  if (process.env.GITHUB_STEP_SUMMARY)
    await appendFile(
      process.env.GITHUB_STEP_SUMMARY,
      "[Open Pocket Library](" + live + ") · " + id + "\n",
    );
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    await main();
  } catch {
    console.error("API deployment failed");
    process.exitCode = 1;
  }
}

function client(token, send) {
  return async function api(path, body) {
    const url = new URL("https://api.vercel.com");
    url.pathname = path;
    url.searchParams.set("teamId", team);
    const res = await send(url, {
      method: body ? "POST" : "GET",
      headers: {
        Authorization: "Bearer " + token,
        "Content-Type": "application/json",
      },
      body: body ? JSON.stringify(body) : undefined,
      redirect: "error",
      signal: AbortSignal.timeout(60000),
    });
    if (!res.ok) throw new Error("Vercel API HTTP " + res.status);
    return res.json();
  };
}
