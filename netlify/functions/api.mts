import { isIP } from "node:net";
import serverless from "serverless-http";

type NetlifyApiContext = {
  ip?: string;
  requestId?: string;
};

type NetlifyRuntime = {
  env: { get(name: string): string | undefined };
};

type GatewayV2Event = {
  version: "2.0";
  routeKey: "$default";
  rawPath: string;
  rawQueryString: string;
  headers: Record<string, string>;
  requestContext: {
    requestId?: string;
    http: {
      method: string;
      path: string;
      protocol: string;
      sourceIp: string;
      userAgent: string;
    };
  };
  body: string;
  isBase64Encoded: true;
};

type GatewayV2Response = {
  statusCode?: number;
  headers?: Record<string, string | number | boolean>;
  cookies?: string[];
  body?: string;
  isBase64Encoded?: boolean;
};

const RUNTIME_ENV_KEYS = [
  "SUPABASE_URL",
  "SUPABASE_PUBLISHABLE_KEY",
  "SUPABASE_ANON_KEY",
  "SUPABASE_SERVICE_ROLE_KEY",
  "REDIS_URL",
  "CORS_ORIGIN",
  "CANONICAL_ORIGIN",
  "CSP_FRAME_ANCESTORS",
  "MAINTENANCE_MODE",
  "LOG_LEVEL",
  "BODY_LIMIT",
  "RATE_LIMIT_WINDOW_MS",
  "RATE_LIMIT_MAX",
  "SUPABASE_ANALYTICS_TABLE",
  "SUPABASE_REQUEST_TIMEOUT_MS",
  "ANALYTICS_DISABLE_SUPABASE",
  "ANALYTICS_DISABLE_FILE_STORAGE",
  "ANALYTICS_EVENTS_FILE",
  "STORY_CLEANUP_SECRET",
  "TSRG_CURSOR_SECRET",
  "ADMIN_EMAILS",
  "SENTRY_DSN",
  "SENTRY_RELEASE",
  "SUPABASE_POST_MODERATION_ENABLED",
  "SUPABASE_TSRG_SNAPSHOT_CANDIDATES_ENABLED",
  "SUPABASE_SHARED_POSTS_ENABLED",
  "SUPABASE_SHARED_COMMENTS_ENABLED",
  "SUPABASE_WEIGHTED_AGREEMENT_ENABLED",
  "SUPABASE_TSRG_LIVE_ENABLED",
  "SUPABASE_FOLLOWING_ENABLED",
  "SUPABASE_SHARED_STORIES_ENABLED",
  "SUPABASE_SHARED_MESSAGING_ENABLED",
  "SUPABASE_SHARED_HABITS_ENABLED",
  "SUPABASE_SHARED_COMMUNITIES_ENABLED",
  "SUPABASE_MENTORSHIP_ENABLED",
  "SUPABASE_BRAIN_COLLABORATION_ENABLED",
  "SUPABASE_BRAIN_SNAPSHOT_CAS_ENABLED",
] as const;

function loadFunctionEnvironment(): void {
  const runtime = (globalThis as typeof globalThis & { Netlify?: NetlifyRuntime }).Netlify;
  if (runtime) {
    for (const name of RUNTIME_ENV_KEYS) {
      const value = runtime.env.get(name);
      if (typeof value === "string") process.env[name] = value;
    }
  }
  // Production rate limiting must fail closed when Redis is absent.
  process.env.NODE_ENV = "production";
  // Do not trust caller-supplied X-Forwarded-For in the Netlify adapter.
  process.env.TRUST_PROXY = "false";
}

export async function toGatewayV2Event(
  request: Request,
  context: NetlifyApiContext,
): Promise<GatewayV2Event> {
  const sourceIp = context.ip ?? "";
  if (isIP(sourceIp) === 0) throw new Error("Netlify did not provide a trusted client IP.");

  const url = new URL(request.url);
  const headers: Record<string, string> = {};
  request.headers.forEach((value, key) => { headers[key.toLowerCase()] = value; });
  if (context.requestId) headers["x-nf-request-id"] = context.requestId;

  const body = Buffer.from(await request.arrayBuffer());
  return {
    version: "2.0",
    routeKey: "$default",
    rawPath: url.pathname,
    rawQueryString: url.search.startsWith("?") ? url.search.slice(1) : "",
    headers,
    requestContext: {
      requestId: context.requestId,
      http: {
        method: request.method,
        path: url.pathname,
        protocol: "HTTP/1.1",
        sourceIp,
        userAgent: headers["user-agent"] ?? "",
      },
    },
    body: body.toString("base64"),
    isBase64Encoded: true,
  };
}

function toWebResponse(result: GatewayV2Response): Response {
  const headers = new Headers();
  for (const [name, value] of Object.entries(result.headers ?? {})) {
    if (value !== undefined && value !== null) headers.set(name, String(value));
  }
  for (const cookie of result.cookies ?? []) headers.append("set-cookie", cookie);
  const status = result.statusCode ?? 502;
  const body = result.isBase64Encoded ? Buffer.from(result.body ?? "", "base64") : (result.body ?? "");
  return new Response(status === 204 || status === 205 || status === 304 ? null : body, {status, headers});
}

let expressHandlerPromise: Promise<ReturnType<typeof serverless>> | undefined;
async function getExpressHandler(): Promise<ReturnType<typeof serverless>> {
  expressHandlerPromise ??= import("../../api-server/src/app").then(async ({default: apiApp}) => {
    // Warn once when this production runtime has no shared rate-limit store.
    const { warnIfRateLimitStoreMissing } = await import("../../api-server/src/lib/rate-limit");
    warnIfRateLimitStoreMissing();
    return serverless(apiApp);
  });
  return expressHandlerPromise;
}

export async function handler(request: Request, context: NetlifyApiContext): Promise<Response> {
  loadFunctionEnvironment();
  const pathname = new URL(request.url).pathname;
  if (process.env.MAINTENANCE_MODE === "true" && pathname !== "/api/healthz") {
    return Response.json(
      {error: "Maintenance in progress."},
      {
        status: 503,
        headers: {
          "Cache-Control": "no-store",
          "Retry-After": "60",
          "X-Content-Type-Options": "nosniff",
        },
      },
    );
  }
  let event: GatewayV2Event;
  try {
    event = await toGatewayV2Event(request, context);
  } catch {
    return Response.json(
      {error: "Trusted request context is unavailable."},
      {
        status: 503,
        headers: {
          "Cache-Control": "no-store",
          "Retry-After": "5",
          "X-Content-Type-Options": "nosniff",
        },
      },
    );
  }
  try {
    const expressHandler = await getExpressHandler();
    const result = await expressHandler(event, {}) as GatewayV2Response;
    return toWebResponse(result);
  } catch {
    return Response.json(
      {error: "API runtime temporarily unavailable."},
      {
        status: 503,
        headers: {
          "Cache-Control": "no-store",
          "Retry-After": "5",
          "X-Content-Type-Options": "nosniff",
        },
      },
    );
  }
}

export const config = {path: ["/api", "/api/*"]};
export default handler;
