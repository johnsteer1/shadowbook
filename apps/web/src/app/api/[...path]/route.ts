import { getServerApiBaseUrl } from "@/lib/api/client";
import type { NextRequest } from "next/server";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const FIXED_HOP_BY_HOP_HEADERS = [
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "host",
  "content-length",
];

function buildHopByHopExclusionSet(headers: Headers): Set<string> {
  const excluded = new Set<string>(FIXED_HOP_BY_HOP_HEADERS);
  const connectionHeader = headers.get("connection");
  if (connectionHeader) {
    for (const token of connectionHeader.split(",")) {
      const normalized = token.trim().toLowerCase();
      if (normalized) {
        excluded.add(normalized);
      }
    }
  }
  return excluded;
}

function getUpstreamBaseUrl(): string {
  return getServerApiBaseUrl().replace(/\/$/, "");
}

async function proxyRequest(
  request: NextRequest,
  context: { params: Promise<{ path: string[] }> },
): Promise<Response> {
  const { path } = await context.params;
  const search = request.nextUrl.search || "";
  const upstreamUrl = `${getUpstreamBaseUrl()}/api/${path.join("/")}${search}`;

  const reqExcluded = buildHopByHopExclusionSet(request.headers);
  const headers = new Headers();
  request.headers.forEach((value, key) => {
    if (!reqExcluded.has(key.toLowerCase())) {
      headers.set(key, value);
    }
  });

  const hasBody = request.method !== "GET" && request.method !== "HEAD";
  const body = hasBody ? await request.arrayBuffer() : undefined;

  let upstream: Response;
  try {
    upstream = await fetch(upstreamUrl, {
      method: request.method,
      headers,
      body,
      redirect: "manual",
      cache: "no-store",
    });
  } catch {
    return Response.json({ detail: "Upstream Shadowbook API is unreachable." }, { status: 502 });
  }

  const resExcluded = buildHopByHopExclusionSet(upstream.headers);
  const responseHeaders = new Headers();
  upstream.headers.forEach((value, key) => {
    const lower = key.toLowerCase();
    if (!resExcluded.has(lower) && lower !== "set-cookie") {
      responseHeaders.set(key, value);
    }
  });

  const setCookies = upstream.headers.getSetCookie?.() ?? [];
  for (const cookie of setCookies) {
    responseHeaders.append("set-cookie", cookie);
  }

  if (upstream.headers.get("content-type")?.includes("text/event-stream")) {
    responseHeaders.set("cache-control", "no-cache, no-transform");
    responseHeaders.set("x-accel-buffering", "no");
  }

  return new Response(upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: responseHeaders,
  });
}

export const GET = proxyRequest;
export const POST = proxyRequest;
export const PUT = proxyRequest;
export const PATCH = proxyRequest;
export const DELETE = proxyRequest;
