import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getAuthUser, handle, jsonError } from "@/lib/api-helpers";

export const dynamic = "force-dynamic";

/** Lista de chats del usuario (más recientes primero). */
export async function GET(): Promise<NextResponse> {
  return handle(async () => {
    const user = await getAuthUser();
    if (!user) return jsonError("No autenticado", 401);
    const chats = await db.chat.findMany({
      where: { userId: user.id },
      select: { id: true, title: true, createdAt: true, updatedAt: true },
      orderBy: { updatedAt: "desc" },
      take: 200,
    });
    return NextResponse.json({ chats });
  });
}

/** Crea un chat nuevo (título por defecto "Nuevo Chat"). */
export async function POST(req: NextRequest): Promise<NextResponse> {
  return handle(async () => {
    const user = await getAuthUser();
    if (!user) return jsonError("No autenticado", 401);
    const chat = await db.chat.create({
      data: { userId: user.id, title: "Nuevo Chat" },
      select: { id: true, title: true, createdAt: true, updatedAt: true },
    });
    return NextResponse.json({ chat }, { status: 201 });
  });
}
