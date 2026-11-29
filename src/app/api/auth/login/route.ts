import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { verifyPassword } from "@/lib/auth";
import { handle, jsonError, setSessionCookie } from "@/lib/api-helpers";

export const dynamic = "force-dynamic";

const schema = z.object({
  email: z.string().min(3).max(190),
  password: z.string().min(1).max(128),
});

export async function POST(req: NextRequest): Promise<NextResponse> {
  return handle(async () => {
    const parsed = schema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) {
      return jsonError("Correo y contraseña son obligatorios");
    }
    const email = parsed.data.email.trim().toLowerCase();
    const user = await db.user.findUnique({ where: { email } });
    if (!user || !verifyPassword(parsed.data.password, user.passwordHash)) {
      return jsonError("Correo o contraseña incorrectos", 401);
    }
    const safe = { id: user.id, name: user.name, email: user.email };
    const res = NextResponse.json({ user: safe });
    setSessionCookie(res, safe);
    return res;
  });
}
