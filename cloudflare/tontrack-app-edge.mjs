import { httpServerHandler } from "cloudflare:node";
import serverModule from "../server.js";

const nodeHandler = httpServerHandler(serverModule.server);

// The edge is a thin front door: it serves the app's static files and sends the
// API to the Railway heavy origin, where one copy of the backend runs without
// Workers free-plan subrequest and CPU limits. Only Telegram Mini App routes stay
// here, because their sign-in check and signed media tickets use this Worker's
// bot token and must be verified by the same runtime that issued them.
function staysOnEdge(pathname) {
  return pathname.startsWith("/api/telegram/");
}

function isHeavyRequest(pathname, method) {
  if (!pathname.startsWith("/api/") || staysOnEdge(pathname)) return false;
  return method === "GET" || method === "HEAD" || method === "POST";
}

function configureRegistryService(env) {
  globalThis.__tontrackRegistryFetch = env.REGISTRY_SERVICE
    ? (url, options) => env.REGISTRY_SERVICE.fetch(new Request(url, options))
    : null;
}

// TON DNS, usernames and anonymous numbers are out of scope. Strip them if an
// older heavy origin still returns them, so they never reach totals or the UI.
function stripIdentityAssets(payload) {
  const assets = payload?.assets || {};
  delete assets.dns;
  delete assets.usernames;
  delete assets.anonymousNumbers;
  if (payload?.summary) {
    const oldIdentityValue = Number(payload.summary.identityValueUsd || 0);
    payload.summary.totalUsd = Math.max(0, Number(payload.summary.totalUsd || 0) - oldIdentityValue);
    delete payload.summary.identityValueUsd;
    delete payload.summary.dnsCount;
    delete payload.summary.usernameCount;
    delete payload.summary.anonymousNumberCount;
  }
  return payload;
}

async function proxyToHeavyOrigin(request, env) {
  const origin = String(env.HEAVY_API_ORIGIN || "").replace(/\/+$/, "");
  if (!origin) return null;
  const incoming = new URL(request.url);
  const target = new URL(`${incoming.pathname}${incoming.search}`, origin);
  const headers = new Headers(request.headers);
  headers.set("x-tontrack-edge-origin", incoming.origin);
  let response;
  try {
    response = await fetch(new Request(target, {
      method: request.method,
      headers,
      body: request.method === "GET" || request.method === "HEAD" ? undefined : request.body,
      redirect: "follow",
    }));
  } catch {
    return null;
  }
  if (incoming.pathname !== "/api/wallet" || !response.ok) return response;
  const payload = stripIdentityAssets(await response.json());
  const responseHeaders = new Headers(response.headers);
  responseHeaders.set("content-type", "application/json; charset=utf-8");
  responseHeaders.set("cache-control", "no-store");
  return new Response(JSON.stringify(payload), { status: response.status, headers: responseHeaders });
}

export default {
  async fetch(request, env, ctx) {
    configureRegistryService(env);
    const pathname = new URL(request.url).pathname;
    if (isHeavyRequest(pathname, request.method)) {
      const proxied = await proxyToHeavyOrigin(request, env);
      if (proxied) return proxied;
    }
    if (pathname.startsWith("/api/") || pathname === "/tonconnect-manifest.json") {
      return nodeHandler.fetch(request, env, ctx);
    }
    return env.ASSETS.fetch(request);
  },
};
