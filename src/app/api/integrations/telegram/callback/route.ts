import { NextRequest, NextResponse } from "next/server";
import { createHash } from "crypto";
import { db } from "@/lib/db";
import { decryptSecret, encryptSecret } from "@/lib/secure";
import { getAuthUser, handle, jsonError } from "@/lib/api-helpers";

export const dynamic = "force-dynamic";

/**
 * Callback del widget de Login de Telegram (data-auth-url).
 * Verifica la firma hash con el token del bot previamente guardado y
 * añade los datos de la cuenta a la integración.
 */
export async function GET(req: NextRequest): Promise<NextResponse> {
  return handle(async () => {
    const user = await getAuthUser();
    if (!user) return NextResponse.redirect(new URL("/?integracion=telegram&error=sesion", req.url));

    const q = req.nextUrl.searchParams;
    const hash = q.get("hash");
    if (!hash) return NextResponse.redirect(new URL("/?integracion=telegram&error=firma", req.url));

    const integration = await db.integration.findFirst({
      where: { userId: user.id, provider: "telegram" },
      select: { tokenEnc: true, metaEnc: true },
    });
    if (!integration) {
      return NextResponse.redirect(
        new URL("/?integracion=telegram&error=guarda-bot-primero", req.url),
      );
    }

    const botToken = decryptSecret(integration.tokenEnc);
    if (!botToken) {
      return NextResponse.redirect(new URL("/?integracion=telegram&error=interno", req.url));
    }

    // Verificación oficial: sha256(secret, data_check_string) donde secret = sha1(bot_token)
    const fields: string[] = [];
    for (const [key, value] of q.entries()) {
      if (key === "hash" || key === "sig") continue;
      if (value) fields.push(`${key}=${value}`);
    }
    const dataCheckString = fields.sort().join("\n");
    const secret = createHash("sha1").update(botToken).digest();
    const computed = createHash("sha256").update(secret).update(dataCheckString).digest("hex");
    if (computed !== hash) {
      return NextResponse.redirect(new URL("/?integracion=telegram&error=firma", req.url));
    }

    const login = {
      id: q.get("id"),
      username: q.get("username") ? `@${q.get("username")}` : (q.get("first_name") || null),
      firstName: q.get("first_name"),
      lastName: q.get("last_name"),
      authDate: q.get("auth_date"),
    };

    let meta: Record<string, any> = {};
    try {
      meta = JSON.parse(decryptSecret(integration.metaEnc || "") || "{}");
    } catch {
      meta = {};
    }
    meta.login = login;
    meta.allow = meta.allow !== false;

    await db.integration.update({
      where: {
        userId_provider: { userId: user.id, provider: "telegram" },
      },
      data: { metaEnc: encryptSecret(JSON.stringify(meta)) },
    });

    return NextResponse.redirect(new URL("/?integracion=telegram&ok=1", req.url));
  });
}
