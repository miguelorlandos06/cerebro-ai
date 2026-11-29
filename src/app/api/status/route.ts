import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { handle } from "@/lib/api-helpers";

export const dynamic = "force-dynamic";

/** Estado del runner de IA (lo escribe el motor WebSocket cada 5 s). */
export async function GET(): Promise<NextResponse> {
  return handle(async () => {
    const status = await db.runnerStatus.findUnique({
      where: { id: "singleton" },
      select: { online: true, model: true, lastSeen: true },
    });
    return NextResponse.json({
      runner: status ?? { online: false, model: null, lastSeen: null },
    });
  });
}
