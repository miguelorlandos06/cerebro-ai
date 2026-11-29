import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { encryptSecret, decryptSecret, defaultScopes } from "@/lib/secure";
import { getAuthUser, handle, jsonError } from "@/lib/api-helpers";

export const dynamic = "force-dynamic";

const schema = z.object({
  pat: z.string().min(10, "El token es demasiado corto").max(255),
  scopes: z
    .object({
      read: z.boolean().optional(),
      write: z.boolean().optional(),
      full: z.boolean().optional(),
    })
    .optional(),
  allow: z.boolean().optional(),
});

/**
 * Guarda un Personal Access Token de GitHub (cifrado en reposo) validándolo
 * contra la API de GitHub cuando hay salida a internet. Si no hay red, se guarda
 * como "sin verificar" para no bloquear la configuración en entornos aislados.
 */
export async function PUT(req: NextRequest): Promise<NextResponse> {
  return handle(async () => {
    const user = await getAuthUser();
    if (!user) return jsonError("No autenticado", 401);

    const parsed = schema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) {
      return jsonError(parsed.error.issues[0]?.message || "Datos inválidos");
    }
    const { pat } = parsed.data;
    const scopes = { ...defaultScopes(), ...(parsed.data.scopes || {}) };
    const allow = parsed.data.allow !== false;

    let username: string | null = null;
    let verified = false;
    let warning: string | null = null;

    try {
      const res = await fetch("https://api.github.com/user", {
        headers: {
          Authorization: `Bearer ${pat}`,
          Accept: "application/vnd.github+json",
          "User-Agent": "cerebro-ia",
        },
        signal: AbortSignal.timeout(8000),
      });
      if (res.status === 401 || res.status === 403) {
        return jsonError("Token rechazado por GitHub (inválido o sin permisos)", 400);
      }
      if (res.ok) {
        const data = (await res.json().catch(() => null)) as { login?: string } | null;
        username = data?.login ?? null;
        verified = true;
      } else {
        warning = "GitHub respondió " + res.status + "; token guardado sin verificar";
      }
    } catch {
      warning = "No se pudo contactar a api.github.com desde el servidor; token guardado sin verificar";
    }

    const meta = { username, verified, source: "pat", scopes, allow, linkedAt: new Date().toISOString() };

    await db.integration.upsert({
      where: { userId_provider: { userId: user.id, provider: "github" } },
      create: {
        userId: user.id,
        provider: "github",
        tokenEnc: encryptSecret(pat),
        metaEnc: encryptSecret(JSON.stringify(meta)),
      },
      update: {
        tokenEnc: encryptSecret(pat),
        metaEnc: encryptSecret(JSON.stringify(meta)),
      },
    });

    return NextResponse.json({
      github: {
        linked: true,
        username,
        verified,
        source: "pat",
        scopes,
        allow,
        updatedAt: new Date().toISOString(),
      },
      warning,
    });
  });
}

/** Desvincula GitHub. */
export async function DELETE(): Promise<NextResponse> {
  return handle(async () => {
    const user = await getAuthUser();
    if (!user) return jsonError("No autenticado", 401);
    await db.integration.deleteMany({
      where: { userId: user.id, provider: "github" },
    });
    return NextResponse.json({ ok: true });
  });
}

const patchSchema = z.object({
  scopes: z
    .object({ read: z.boolean(), write: z.boolean(), full: z.boolean() })
    .partial()
    .optional(),
  allow: z.boolean().optional(),
});

/** Actualiza alcances/permiso sin cambiar el token. */
export async function PATCH(req: NextRequest): Promise<NextResponse> {
  return handle(async () => {
    const user = await getAuthUser();
    if (!user) return jsonError("No autenticado", 401);
    const parsed = patchSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return jsonError("Datos inválidos");

    const row = await db.integration.findFirst({
      where: { userId: user.id, provider: "github" },
      select: { tokenEnc: true, metaEnc: true, updatedAt: true },
    });
    if (!row) return jsonError("GitHub no está vinculado", 404);

    let meta: Record<string, any> = {};
    try {
      meta = JSON.parse(decryptSecret(row.metaEnc || "") || "{}");
    } catch {
      meta = {};
    }
    meta.scopes = { ...(meta.scopes ?? { read: true, write: false, full: false }), ...(parsed.data.scopes || {}) };
    if (typeof parsed.data.allow === "boolean") meta.allow = parsed.data.allow;

    await db.integration.update({
      where: { userId_provider: { userId: user.id, provider: "github" } },
      data: { metaEnc: encryptSecret(JSON.stringify(meta)) },
    });

    return NextResponse.json({
      github: {
        linked: true,
        username: meta.username ?? null,
        verified: !!meta.verified,
        source: meta.source ?? "pat",
        scopes: meta.scopes,
        allow: meta.allow !== false,
        updatedAt: new Date().toISOString(),
      },
    });
  });
}
