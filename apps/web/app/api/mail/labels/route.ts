import { labelsCreatePost, labelsListGet } from "@/lib/server/handlers";
import { errorResponse } from "@/lib/server/http";
import { getDeps } from "@/lib/server/runtime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  try {
    return await labelsListGet(request, getDeps());
  } catch (error) {
    return errorResponse(error, undefined);
  }
}

export async function POST(request: Request): Promise<Response> {
  try {
    return await labelsCreatePost(request, getDeps());
  } catch (error) {
    return errorResponse(error, undefined);
  }
}
