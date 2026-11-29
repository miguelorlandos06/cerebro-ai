import { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import { db } from "@/lib/db";
import {
  SESSION_COOKIE,
  cookieOptions,
  hashPassword,
  signToken,
  verifyToken,
} from "@/lib/auth";

export const dynamic = "force-dynamic";

interface SessionPayload {
  uid: string;
  email: string;
  name: string;
  exp: number;
}

/** Lee el usuario autenticado desde la cookie de sesión (o null). */
export async function getAuthUser(): Promise<{
  id: string;
  email: string;
  name: string;
} | null> {
  const store = await cookies();
  const payload = verifyToken(store.get(SESSION_COOKIE)?.value) as SessionPayload | null;
  if (!payload) return null;
  const user = await db.user.findUnique({
    where: { id: payload.uid },
    select: { id: true, email: true, name: true },
  });
  return user;
}

/** Fija la cookie de sesión en la respuesta. */
export function setSessionCookie(
  res: NextResponse,
  user: { id: string; email: string; name: string },
): void {
  const token = signToken({ uid: user.id, email: user.email, name: user.name });
  res.cookies.set(SESSION_COOKIE, token, cookieOptions());
}

/** Limpia la cookie de sesión. */
export function clearSessionCookie(res: NextResponse): void {
  res.cookies.set(SESSION_COOKIE, "", { ...cookieOptions(), maxAge: 0 });
}

/** Respuesta JSON estándar de error. */
export function jsonError(message: string, status = 400): NextResponse {
  return NextResponse.json({ error: message }, { status });
}

/** Envoltura con manejo de errores para handlers. */
export async function handle(
  fn: () => Promise<NextResponse>,
): Promise<NextResponse> {
  try {
    return await fn();
  } catch (e) {
    console.error("[api]", e);
    return jsonError("Error interno del servidor", 500);
  }
}
