import { NextResponse } from "next/server";
import { clearSessionCookie, handle } from "@/lib/api-helpers";

export const dynamic = "force-dynamic";

export async function POST(): Promise<NextResponse> {
  return handle(async () => {
    const res = NextResponse.json({ ok: true });
    clearSessionCookie(res);
    return res;
  });
}
