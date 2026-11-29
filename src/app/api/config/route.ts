import { NextResponse } from "next/server";
import { handle } from "@/lib/api-helpers";

export const dynamic = "force-dynamic";

/** Configuración pública del frontend (feature flags y conexión del motor). */
export async function GET(): Promise<NextResponse> {
  return handle(async () => {
    return NextResponse.json({
      githubOAuth: !!process.env.GITHUB_CLIENT_ID,
      telegramLogin: !!process.env.TELEGRAM_BOT_NAME,
      telegramBotName: process.env.TELEGRAM_BOT_NAME || null,
      engine: process.env.SOCKET_PATH
        ? { path: process.env.SOCKET_PATH, port: null } // producción: servidor único
        : { path: "/", port: 3003 }, // sandbox: mini-servicio vía gateway
    });
  });
}
