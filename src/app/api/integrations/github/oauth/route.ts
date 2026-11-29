import { NextRequest, NextResponse } from "next/server";
import { randomBytes } from "crypto";
import { getAuthUser, handle, jsonError } from "@/lib/api-helpers";

export const dynamic = "force-dynamic";

const STATE_COOKIE = "gh_oauth_state";

/**
 * Inicia el flujo OAuth de GitHub. Requiere GITHUB_CLIENT_ID y GITHUB_CLIENT_SECRET
 * configurados en el servidor (GitHub App / OAuth App).
 */
export async function GET(req: NextRequest): Promise<NextResponse> {
  return handle(async () => {
    const clientId = process.env.GITHUB_CLIENT_ID;
    if (!clientId) {
      return jsonError(
        "OAuth no está configurado en este servidor (falta GITHUB_CLIENT_ID). Usa un Personal Access Token o configura la GitHub App.",
        501,
      );
    }
    const user = await getAuthUser();
    if (!user) return jsonError("No autenticado", 401);

    const origin = process.env.APP_URL || req.nextUrl.origin;
    const state = randomBytes(16).toString("hex");

    const url = new URL("https://github.com/login/oauth/authorize");
    url.searchParams.set("client_id", clientId);
    url.searchParams.set("redirect_uri", `${origin}/api/integrations/github/callback`);
    url.searchParams.set("scope", "read:user repo");
    url.searchParams.set("state", state);

    const res = NextResponse.redirect(url.toString());
    res.cookies.set(STATE_COOKIE, state, {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      maxAge: 900,
      path: "/",
    });
    return res;
  });
}
