import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { encryptSecret, decryptSecret } from "@/lib/secure";
import { getAuthUser, handle, jsonError } from "@/lib/api-helpers";

export const dynamic = "force-dynamic";

const schema = z.object({
  botToken: z.string().min(10, "El token del bot es demasiado corto").max(255),
  chatId: z.string().max(64).optional().nullable(),
  allow: z.boolean().optional(),
});

/**
 * Guarda el token del bot de Telegram (cifrado) validándolo contra getMe
 * cuando hay salida a internet. chatId opcional para que el bot pueda escribirte.
 */
export async function PUT(req: NextRequest): Promise<NextResponse> {
  return handle(async () => {
    const user = await getAuthUser();
    if (!user) return jsonError("No autenticado", 401);

    const parsed = schema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) {
      return jsonError(parsed.error.issues[0]?.message || "Datos inválidos");
    }
    const { botToken, chatId } = parsed.data;
    const allow = parsed.data.allow !== false;

    let username: string | null = null;
    let verified = false;
    let warning: string | null = null;

    try {
      const res = await fetch(`https://api.telegram.org/bot${botToken}/getMe`, {
        signal: AbortSignal.timeout(8000),
      });
      if (res.status === 401) {
        return jsonError("Token de bot rechazado por Telegram", 400);
      }
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        result?: { username?: string };
      } | null;
      if (data?.ok) {
        username = data.result?.username ? `@${data.result.username}` : null;
        verified = true;
      } else {
        warning = "Telegram no confirmó el token; guardado sin verificar";
      }
    } catch {
      warning = "No se pudo contactar a api.telegram.org desde el servidor; guardado sin verificar";
    }

    const meta = {
      username,
      chatId: chatId || null,
      verified,
      allow,
      linkedAt: new Date().toISOString(),
    };

    await db.integration.upsert({
      where: { userId_provider: { userId: user.id, provider: "telegram" } },
      create: {
        userId: user.id,
        provider: "telegram",
        tokenEnc: encryptSecret(botToken),
        metaEnc: encryptSecret(JSON.stringify(meta)),
      },
      update: {
        tokenEnc: encryptSecret(botToken),
        metaEnc: encryptSecret(JSON.stringify(meta)),
      },
    });

    return NextResponse.json({
      telegram: {
        linked: true,
        username,
        chatId: chatId || null,
        verified,
        allow,
        updatedAt: new Date().toISOString(),
      },
      warning,
    });
  });
}

/** Desvincula Telegram. */
export async function DELETE(): Promise<NextResponse> {
  return handle(async () => {
    const user = await getAuthUser();
    if (!user) return jsonError("No autenticado", 401);
    await db.integration.deleteMany({
      where: { userId: user.id, provider: "telegram" },
    });
    return NextResponse.json({ ok: true });
  });
}

const patchSchema = z.object({
  chatId: z.string().max(64).nullable().optional(),
  allow: z.boolean().optional(),
});

/** Actualiza chatId/permiso sin cambiar el token del bot. */
export async function PATCH(req: NextRequest): Promise<NextResponse> {
  return handle(async () => {
    const user = await getAuthUser();
    if (!user) return jsonError("No autenticado", 401);
    const parsed = patchSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return jsonError("Datos inválidos");

    const row = await db.integration.findFirst({
      where: { userId: user.id, provider: "telegram" },
      select: { tokenEnc: true, metaEnc: true },
    });
    if (!row) return jsonError("Telegram no está vinculado", 404);

    let meta: Record<string, any> = {};
    try {
      meta = JSON.parse(decryptSecret(row.metaEnc || "") || "{}");
    } catch {
      meta = {};
    }
    if (parsed.data.chatId !== undefined) meta.chatId = parsed.data.chatId;
    if (typeof parsed.data.allow === "boolean") meta.allow = parsed.data.allow;

    await db.integration.update({
      where: { userId_provider: { userId: user.id, provider: "telegram" } },
      data: { metaEnc: encryptSecret(JSON.stringify(meta)) },
    });

    return NextResponse.json({
      telegram: {
        linked: true,
        username: meta.username ?? null,
        chatId: meta.chatId ?? null,
        verified: !!meta.verified,
        allow: meta.allow !== false,
        login: meta.login ?? null,
        updatedAt: new Date().toISOString(),
      },
    });
  });
}
