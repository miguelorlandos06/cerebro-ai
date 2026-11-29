import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { getAuthUser, handle, jsonError } from "@/lib/api-helpers";

export const dynamic = "force-dynamic";

interface Ctx {
  params: Promise<{ id: string }>;
}

/** Devuelve un chat con todos sus mensajes (verificando propiedad). */
export async function GET(_req: NextRequest, ctx: Ctx): Promise<NextResponse> {
  return handle(async () => {
    const user = await getAuthUser();
    if (!user) return jsonError("No autenticado", 401);
    const { id } = await ctx.params;
    const chat = await db.chat.findFirst({
      where: { id, userId: user.id },
      include: {
        messages: {
          select: { id: true, role: true, content: true, createdAt: true },
          orderBy: { createdAt: "asc" },
        },
      },
    });
    if (!chat) return jsonError("Chat no encontrado", 404);
    return NextResponse.json({
      chat: {
        id: chat.id,
        title: chat.title,
        createdAt: chat.createdAt,
        updatedAt: chat.updatedAt,
        messages: chat.messages,
      },
    });
  });
}

/** Renombra un chat. */
export async function PATCH(req: NextRequest, ctx: Ctx): Promise<NextResponse> {
  return handle(async () => {
    const user = await getAuthUser();
    if (!user) return jsonError("No autenticado", 401);
    const { id } = await ctx.params;
    const body = await req.json().catch(() => null);
    const title = typeof body?.title === "string" ? body.title.trim().slice(0, 80) : "";
    if (!title) return jsonError("Título inválido");
    const chat = await db.chat.updateMany({
      where: { id, userId: user.id },
      data: { title },
    });
    if (chat.count === 0) return jsonError("Chat no encontrado", 404);
    return NextResponse.json({ ok: true, title });
  });
}

/** Elimina un chat (con sus mensajes y jobs, en cascada). */
export async function DELETE(_req: NextRequest, ctx: Ctx): Promise<NextResponse> {
  return handle(async () => {
    const user = await getAuthUser();
    if (!user) return jsonError("No autenticado", 401);
    const { id } = await ctx.params;
    const res = await db.chat.deleteMany({ where: { id, userId: user.id } });
    if (res.count === 0) return jsonError("Chat no encontrado", 404);
    return NextResponse.json({ ok: true });
  });
}
