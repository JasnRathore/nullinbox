import { messageDelete, messageGet, messagePatch } from "@/lib/server/handlers";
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
    return await messageGet(request, getDeps(), { id });
  } catch (error) {
    return errorResponse(error, undefined);
  }
}

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  try {
    const { id } = await params;
    return await messagePatch(request, getDeps(), { id });
  } catch (error) {
    return errorResponse(error, undefined);
  }
}

export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  try {
    const { id } = await params;
    return await messageDelete(request, getDeps(), { id });
  } catch (error) {
    return errorResponse(error, undefined);
  }
}
