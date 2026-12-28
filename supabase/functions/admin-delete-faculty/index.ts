import { createClient } from "npm:@supabase/supabase-js@2.120.0";

const DEFAULT_ALLOWED_ORIGINS = [
  "https://mt-tiyi-college-attendance.pages.dev",
];

function parseAllowedOrigins(): string[] {
  const raw = Deno.env.get("ALLOWED_ORIGINS")?.trim();
  const siteUrl = Deno.env.get("SITE_URL")?.trim();
  const origins = new Set<string>();

  if (raw) {
    for (const part of raw.split(",")) {
      const normalized = part.trim().replace(/\/+$/, "");
      if (normalized && normalized !== "*") {
        origins.add(normalized);
      }
    }
  }
  if (siteUrl) {
    const normalized = siteUrl.replace(/\/+$/, "");
    if (normalized && normalized !== "*") {
      origins.add(normalized);
    }
  }
  if (origins.size === 0) {
    for (const fallback of DEFAULT_ALLOWED_ORIGINS) {
      origins.add(fallback);
    }
  }
  return Array.from(origins);
}

function getCorsContext(req: Request): {
  origin: string | null;
  originAllowed: boolean;
  headers: Record<string, string>;
} {
  const rawOrigin = req.headers.get("Origin");
  const origin = rawOrigin ? rawOrigin.trim().replace(/\/+$/, "") : null;
  const allowedOrigins = parseAllowedOrigins();
  const originAllowed = origin === null ? true : allowedOrigins.includes(origin);

  const headers: Record<string, string> = {
    "Access-Control-Allow-Headers":
      "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    Vary: "Origin",
  };
  if (origin && originAllowed) {
    headers["Access-Control-Allow-Origin"] = origin;
  }

  return { origin, originAllowed, headers };
}

function jsonResponse(
  body: Record<string, unknown>,
  status: number,
  corsHeaders: Record<string, string>
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders,
      "Content-Type": "application/json",
    },
  });
}

function readDefaultJsonKey(envName: string): string | undefined {
  const raw = Deno.env.get(envName);
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw) as Record<string, string>;
    const value = parsed?.default;
    return typeof value === "string" && value.trim() ? value.trim() : undefined;
  } catch {
    return undefined;
  }
}

function isNotFoundError(err: { message?: string; status?: number } | null): boolean {
  if (!err) return false;
  if (err.status === 404) return true;
  const msg = (err.message ?? "").toLowerCase();
  return msg.includes("not found") || msg.includes("user not found");
}

function isConflictOrLastAdminError(
  err: { message?: string; status?: number; code?: string } | null
): boolean {
  if (!err) return false;
  if (err.status === 409) return true;
  if (err.code === "23503" || err.code === "P0001") {
    const msg = (err.message ?? "").toLowerCase();
    if (msg.includes("last active administrator")) return true;
  }
  const msg = (err.message ?? "").toLowerCase();
  return (
    msg.includes("last active administrator") ||
    msg.includes("conflict")
  );
}

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

Deno.serve(async (req: Request) => {
  const cors = getCorsContext(req);

  if (req.method === "OPTIONS") {
    if (!cors.originAllowed) {
      return new Response(null, { status: 403, headers: cors.headers });
    }
    return new Response("ok", { status: 200, headers: cors.headers });
  }

  if (!cors.originAllowed) {
    return jsonResponse({ error: "Origin not allowed." }, 403, cors.headers);
  }

  if (req.method !== "POST") {
    return jsonResponse({ error: "Method not allowed." }, 405, cors.headers);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL")?.trim();
  const publishableKey =
    readDefaultJsonKey("SUPABASE_PUBLISHABLE_KEYS") ??
    Deno.env.get("SUPABASE_ANON_KEY")?.trim();
  const secretKey =
    readDefaultJsonKey("SUPABASE_SECRET_KEYS") ??
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")?.trim();

  if (!supabaseUrl || !publishableKey || !secretKey) {
    return jsonResponse(
      { error: "Edge Function environment is not configured." },
      500,
      cors.headers
    );
  }

  const authHeader = req.headers.get("Authorization") ?? "";
  if (!authHeader.startsWith("Bearer ")) {
    return jsonResponse(
      { error: "Missing authorization bearer token." },
      401,
      cors.headers
    );
  }
  const token = authHeader.slice("Bearer ".length).trim();
  if (!token) {
    return jsonResponse(
      { error: "Missing authorization token." },
      401,
      cors.headers
    );
  }

  const callerClient = createClient(supabaseUrl, publishableKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: userData, error: authErr } =
    await callerClient.auth.getUser(token);
  if (authErr || !userData.user) {
    return jsonResponse(
      { error: "Invalid or expired session token." },
      401,
      cors.headers
    );
  }

  const adminClient = createClient(supabaseUrl, secretKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { data: callerProfile, error: callerErr } = await adminClient
    .from("faculty_profiles")
    .select("id, role, is_active, account_status")
    .eq("id", userData.user.id)
    .maybeSingle();

  if (callerErr) {
    console.error("[admin-delete-faculty] caller profile query failed", callerErr);
    return jsonResponse(
      { error: "Failed to verify administrator permissions." },
      500,
      cors.headers
    );
  }
  if (
    !callerProfile ||
    callerProfile.role !== "admin" ||
    callerProfile.is_active !== true ||
    callerProfile.account_status !== "approved"
  ) {
    return jsonResponse(
      { error: "Only active administrators can remove faculty accounts." },
      403,
      cors.headers
    );
  }

  let targetUserId = "";
  try {
    const payload = (await req.json()) as { userId?: unknown };
    targetUserId =
      typeof payload.userId === "string" ? payload.userId.trim() : "";
  } catch {
    return jsonResponse(
      { error: "Invalid JSON request body." },
      400,
      cors.headers
    );
  }

  if (!UUID_REGEX.test(targetUserId)) {
    return jsonResponse(
      { error: "A valid target userId UUID is required." },
      400,
      cors.headers
    );
  }

  if (targetUserId === userData.user.id) {
    return jsonResponse(
      {
        error:
          "You cannot remove your own active admin account. Ask another administrator to remove it.",
      },
      400,
      cors.headers
    );
  }

  const { data: targetProfile, error: targetErr } = await adminClient
    .from("faculty_profiles")
    .select("id, role, is_active, account_status")
    .eq("id", targetUserId)
    .maybeSingle();

  if (targetErr) {
    console.error("[admin-delete-faculty] target profile query failed", targetErr);
    return jsonResponse(
      { error: "Failed to verify target faculty account." },
      500,
      cors.headers
    );
  }

  if (!targetProfile) {
    const { data: authTarget, error: getUserErr } =
      await adminClient.auth.admin.getUserById(targetUserId);
    if (isNotFoundError(getUserErr) || (!getUserErr && !authTarget?.user)) {
      return jsonResponse(
        { error: "Faculty account not found." },
        404,
        cors.headers
      );
    }
    if (getUserErr) {
      console.error("[admin-delete-faculty] getUserById failed", getUserErr);
      return jsonResponse(
        { error: "Failed to verify target faculty account." },
        500,
        cors.headers
      );
    }
  }

  if (
    targetProfile &&
    targetProfile.role === "admin" &&
    targetProfile.is_active === true &&
    targetProfile.account_status === "approved"
  ) {
    const { count, error: countErr } = await adminClient
      .from("faculty_profiles")
      .select("id", { count: "exact", head: true })
      .eq("role", "admin")
      .eq("is_active", true)
      .eq("account_status", "approved")
      .neq("id", targetUserId);

    if (countErr) {
      console.error("[admin-delete-faculty] admin count query failed", countErr);
      return jsonResponse(
        { error: "Failed to verify remaining administrator count." },
        500,
        cors.headers
      );
    }
    if ((count ?? 0) < 1) {
      return jsonResponse(
        { error: "Cannot remove the last active administrator." },
        409,
        cors.headers
      );
    }
  }

  const { error: deleteErr } =
    await adminClient.auth.admin.deleteUser(targetUserId);
  if (deleteErr) {
    if (isNotFoundError(deleteErr)) {
      return jsonResponse(
        { error: "Faculty account not found." },
        404,
        cors.headers
      );
    }
    if (isConflictOrLastAdminError(deleteErr)) {
      return jsonResponse(
        { error: "Cannot remove the last active administrator." },
        409,
        cors.headers
      );
    }
    console.error("[admin-delete-faculty] deleteUser failed", deleteErr);
    return jsonResponse(
      { error: "Could not remove faculty account." },
      500,
      cors.headers
    );
  }

  console.info(
    JSON.stringify({
      event: "admin_delete_faculty",
      actorUserId: userData.user.id,
      targetUserId,
      targetRole: targetProfile?.role ?? null,
      timestamp: new Date().toISOString(),
    })
  );

  return jsonResponse(
    { ok: true, deletedUserId: targetUserId },
    200,
    cors.headers
  );
});
