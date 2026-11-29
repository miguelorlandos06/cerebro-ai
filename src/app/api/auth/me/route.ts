import { NextResponse } from "next/server";
import { getAuthUser, handle } from "@/lib/api-helpers";

export const dynamic = "force-dynamic";

export async function GET(): Promise<NextResponse> {
  return handle(async () => {
    const user = await getAuthUser();
    if (!user) return NextResponse.json({ user: null }, { status: 401 });
    return NextResponse.json({ user });
  });
}
