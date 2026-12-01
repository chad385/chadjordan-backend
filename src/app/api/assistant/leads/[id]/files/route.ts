import { NextRequest } from "next/server";
import { handleAssistant } from "@/lib/assistant/handle";
import { addAssistantLeadFile } from "@/lib/assistant/leads";

const ASSISTANT_FILE_MAX_BODY_BYTES = 6 * 1024 * 1024;

export async function POST(request: NextRequest) {
  return handleAssistant(request, "add_lead_file", (ctx) => addAssistantLeadFile(ctx), {
    maxBodyBytes: ASSISTANT_FILE_MAX_BODY_BYTES,
  });
}
