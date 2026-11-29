import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { encryptSecret, defaultScopes } from "@/lib/secure";
import { getAuthUser, handle, jsonError } from "@/lib/api-helpers";

export const dynamic = "force-dynamic";

const STATE_COOKIE = "gh_oauth_state";

/** Callback OAuth de GitHub: cambia el code por un token y lo guarda cifrado. */
export async function GET(req: NextRequest): Promise<NextResponse> {
  return handle(async () => {
    const user = await getAuthUser();
    if (!user) return NextResponse.redirect(new URL("/?integracion=github&error=sesion", req.url));

    const code = req.nextUrl.searchParams.get("code");
    const state = req.nextUrl.searchParams.get("state");
    const cookieState = req.cookies.get(STATE_COOKIE)?.value;
    if (!code || !state || state !== cookieState) {
      return NextResponse.redirect(new URL("/?integracion=github&error=estado", req.url));
    }

    const clientId = process.env.GITHUB_CLIENT_ID;
    const clientSecret = process.env.GITHUB_CLIENT_SECRET;
    if (!clientId || !clientSecret) {
      return NextResponse.redirect(new URL("/?integracion=github&error=servidor", req.url));
    }

    // Cambiar code por access token
    let token: string | null = null;
    try {
      const res = await fetch("https://github.com/login/oauth/access_token", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          "User-Agent": "cerebro-ia",
        },
        body: JSON.stringify({
          client_id: clientId,
          client_secret: clientSecret,
          code,
          redirect_uri: `${process.env.APP_URL || req.nextUrl.origin}/api/integrations/github/callback`,
        }),
        signal: AbortSignal.timeout(10000),
      });
      const data = (await res.json().catch(() => null)) as {
        access_token?: string;
        error?: string;
      } | null;
      if (!data?.access_token) {
        return NextResponse.redirect(new URL("/?integracion=github&error=token", req.url));
      }
      token = data.access_token;
    } catch {
      return NextResponse.redirect(new URL("/?integracion=github&error=red", req.url));
    }

    // Datos de la cuenta
    let username: string | null = null;
    try {
      const res = await fetch("https://api.github.com/user", {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/vnd.github+json",
          "User-Agent": "cerebro-ia",
        },
        signal: AbortSignal.timeout(8000),
      });
      const data = (await res.json().catch(() => null)) as { login?: string } | null;
      username = data?.login ?? null;
    } catch {
      /* sin username, pero token válido */
    }

    // El scope pedido es read:user + repo → lectura y escritura
    const meta = {
      username,
      verified: true,
      source: "oauth",
      scopes: { ...defaultScopes(), read: true, write: true },
      allow: true,
      linkedAt: new Date().toISOString(),
    };

    await db.integration.upsert({
      where: { userId_provider: { userId: user.id, provider: "github" } },
      create: {
        userId: user.id,
        provider: "github",
        tokenEnc: encryptSecret(token),
        metaEnc: encryptSecret(JSON.stringify(meta)),
      },
      update: {
        tokenEnc: encryptSecret(token),
        metaEnc: encryptSecret(JSON.stringify(meta)),
      },
    });

    const res = NextResponse.redirect(new URL("/?integracion=github&ok=1", req.url));
    res.cookies.set(STATE_COOKIE, "", { maxAge: 0, path: "/" });
    return res;
  });
}
