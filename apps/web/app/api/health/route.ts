import { healthGet } from "@/lib/server/handlers";
import { errorResponse } from "@/lib/server/http";
import { getDeps } from "@/lib/server/runtime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  try {
    return await healthGet(request, getDeps());
  } catch (error) {
    return errorResponse(error, undefined);
  }
}