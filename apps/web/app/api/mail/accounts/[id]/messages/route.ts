import { messagesListGet } from "@/lib/server/handlers";
import { errorResponse } from "@/lib/server/http";
import { getDeps } from "@/lib/server/runtime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  try {
    const { id } = await params;
    return await messagesListGet(request, getDeps(), { id });
  } catch (error) {
    return errorResponse(error, undefined);
  }
}
