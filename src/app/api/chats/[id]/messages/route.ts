import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { getAuthUser, handle, jsonError } from "@/lib/api-helpers";

export const dynamic = "force-dynamic";

interface Ctx {
  params: Promise<{ id: string }>;
}

const schema = z.object({
  content: z.string().min(1, "El mensaje está vacío").max(8000),
});

/**
 * Añade el mensaje del usuario y crea un Job de inferencia.
 * El motor WebSocket despachará el job al runner conectado (GitHub Actions / simulador).
 * Si el chat sigue con el título por defecto, lo renombra con el inicio del mensaje.
 */
export async function POST(req: NextRequest, ctx: Ctx): Promise<NextResponse> {
  return handle(async () => {
    const user = await getAuthUser();
    if (!user) return jsonError("No autenticado", 401);
    const { id: chatId } = await ctx.params;

    const parsed = schema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) {
      return jsonError(parsed.error.issues[0]?.message || "Mensaje inválido");
    }
    const content = parsed.data.content.trim();

    const chat = await db.chat.findFirst({
      where: { id: chatId, userId: user.id },
      select: { id: true, title: true },
    });
    if (!chat) return jsonError("Chat no encontrado", 404);

    const message = await db.message.create({
      data: { chatId: chat.id, role: "user", content },
      select: { id: true, role: true, content: true, createdAt: true },
    });

    await db.job.create({ data: { chatId: chat.id, userId: user.id, status: "pending" } });

    // Título automático con el primer mensaje
    let newTitle: string | null = null;
    if (chat.title === "Nuevo Chat") {
      newTitle = content.replace(/\s+/g, " ").slice(0, 48).trim();
      await db.chat.update({
        where: { id: chat.id },
        data: { title: newTitle, updatedAt: new Date() },
      });
    } else {
      await db.chat.update({ where: { id: chat.id }, data: { updatedAt: new Date() } });
    }

    return NextResponse.json({ message, chat: { id: chat.id, title: newTitle ?? chat.title } }, { status: 201 });
  });
}
