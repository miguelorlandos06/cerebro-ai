import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { decryptSecret } from "@/lib/secure";
import { getAuthUser, handle, jsonError } from "@/lib/api-helpers";

export const dynamic = "force-dynamic";

/** Estado de las integraciones del usuario (tokens enmascarados, nunca devueltos). */
export async function GET(): Promise<NextResponse> {
  return handle(async () => {
    const user = await getAuthUser();
    if (!user) return jsonError("No autenticado", 401);

    const rows = await db.integration.findMany({
      where: { userId: user.id },
      select: { provider: true, tokenEnc: true, metaEnc: true, updatedAt: true },
    });

    let github = null;
    let telegram = null;

    for (const r of rows) {
      let meta: Record<string, any> = {};
      if (r.metaEnc) {
        try {
          meta = JSON.parse(decryptSecret(r.metaEnc) || "{}");
        } catch {
          meta = {};
        }
      }
      // Comprobación de que el token sigue descifrándose
      const tokenOk = !!decryptSecret(r.tokenEnc);

      if (r.provider === "github") {
        github = {
          linked: tokenOk,
          username: meta.username ?? null,
          verified: !!meta.verified,
          source: meta.source ?? "pat",
          scopes: meta.scopes ?? { read: true, write: false, full: false },
          allow: meta.allow !== false,
          updatedAt: r.updatedAt,
        };
      } else if (r.provider === "telegram") {
        telegram = {
          linked: tokenOk,
          username: meta.username ?? null,
          chatId: meta.chatId ?? null,
          verified: !!meta.verified,
          allow: meta.allow !== false,
          login: meta.login ?? null,
          updatedAt: r.updatedAt,
        };
      }
    }

    return NextResponse.json({ github, telegram });
  });
}
