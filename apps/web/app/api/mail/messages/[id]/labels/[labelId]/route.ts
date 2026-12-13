import { messageLabelDelete } from "@/lib/server/handlers";
import { errorResponse } from "@/lib/server/http";
import { getDeps } from "@/lib/server/runtime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ id: string; labelId: string }> },
): Promise<Response> {
  try {
    const { id, labelId } = await params;
    return await messageLabelDelete(request, getDeps(), { id, labelId });
  } catch (error) {
    return errorResponse(error, undefined);
  }
}
