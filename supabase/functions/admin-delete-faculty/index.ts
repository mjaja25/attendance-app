import { createClient } from "npm:@supabase/supabase-js@2";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function jsonResponse(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...CORS_HEADERS,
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

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: CORS_HEADERS });
  }
  if (req.method !== "POST") {
    return jsonResponse({ error: "Method not allowed." }, 405);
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
      500
    );
  }

  const authHeader = req.headers.get("Authorization") ?? "";
  if (!authHeader.startsWith("Bearer ")) {
    return jsonResponse({ error: "Missing authorization bearer token." }, 401);
  }
  const token = authHeader.slice("Bearer ".length).trim();
  if (!token) {
    return jsonResponse({ error: "Missing authorization token." }, 401);
  }

  const callerClient = createClient(supabaseUrl, publishableKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: userData, error: authErr } =
    await callerClient.auth.getUser(token);
  if (authErr || !userData.user) {
    return jsonResponse({ error: "Invalid or expired session token." }, 401);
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
    return jsonResponse({ error: callerErr.message }, 500);
  }
  if (
    !callerProfile ||
    callerProfile.role !== "admin" ||
    callerProfile.is_active !== true ||
    callerProfile.account_status !== "approved"
  ) {
    return jsonResponse(
      { error: "Only active administrators can remove faculty accounts." },
      403
    );
  }

  let targetUserId = "";
  try {
    const payload = (await req.json()) as { userId?: unknown };
    targetUserId =
      typeof payload.userId === "string" ? payload.userId.trim() : "";
  } catch {
    return jsonResponse({ error: "Invalid JSON request body." }, 400);
  }

  if (!UUID_REGEX.test(targetUserId)) {
    return jsonResponse({ error: "A valid target userId UUID is required." }, 400);
  }

  if (targetUserId === userData.user.id) {
    return jsonResponse(
      {
        error:
          "You cannot remove your own active admin account. Ask another administrator to remove it.",
      },
      400
    );
  }

  const { data: targetProfile, error: targetErr } = await adminClient
    .from("faculty_profiles")
    .select("id, role, is_active, account_status")
    .eq("id", targetUserId)
    .maybeSingle();

  if (targetErr) {
    return jsonResponse({ error: targetErr.message }, 500);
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
      return jsonResponse({ error: countErr.message }, 500);
    }
    if ((count ?? 0) < 1) {
      return jsonResponse(
        { error: "Cannot remove the last active administrator." },
        409
      );
    }
  }

  const { error: deleteErr } =
    await adminClient.auth.admin.deleteUser(targetUserId);
  if (deleteErr) {
    return jsonResponse({ error: deleteErr.message }, 500);
  }

  return jsonResponse({ ok: true, deletedUserId: targetUserId }, 200);
});
