import { receivingListGet } from "@/lib/server/handlers";
import { errorResponse } from "@/lib/server/http";
import { getDeps } from "@/lib/server/runtime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  try {
    return await receivingListGet(request, getDeps());
  } catch (error) {
    return errorResponse(error, undefined);
  }
}