import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { hashPassword } from "@/lib/auth";
import { handle, jsonError, setSessionCookie } from "@/lib/api-helpers";

export const dynamic = "force-dynamic";

const schema = z.object({
  name: z.string().min(2, "El nombre es demasiado corto").max(80),
  email: z
    .string()
    .regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, "Correo electrónico inválido")
    .max(190),
  password: z.string().min(8, "La contraseña debe tener al menos 8 caracteres").max(128),
});

export async function POST(req: NextRequest): Promise<NextResponse> {
  return handle(async () => {
    const parsed = schema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) {
      return jsonError(parsed.error.issues[0]?.message || "Datos inválidos");
    }
    const { name, email, password } = parsed.data;
    const emailNorm = email.trim().toLowerCase();

    const exists = await db.user.findUnique({
      where: { email: emailNorm },
      select: { id: true },
    });
    if (exists) {
      return jsonError("Ese correo electrónico ya está registrado", 409);
    }

    const user = await db.user.create({
      data: { name: name.trim(), email: emailNorm, passwordHash: hashPassword(password) },
      select: { id: true, name: true, email: true },
    });

    const res = NextResponse.json({ user }, { status: 201 });
    setSessionCookie(res, user);
    return res;
  });
}
