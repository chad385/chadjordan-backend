import { NextRequest, NextResponse } from "next/server";
import { authenticateSession, unauthorizedResponse } from "@/lib/api/auth";
import { MAX_LEAD_FILE_BYTES, sniffLeadPdf } from "@/lib/crm/lead-files";
import { listLeadPdfs, storeLeadPdf } from "@/lib/crm/lead-file-store";
import { safeImageFilename } from "@/lib/crm/lead-images";
import { createAdminClient } from "@/lib/supabase/server";

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await authenticateSession(request);
  if (!auth.authenticated) return unauthorizedResponse(auth.error);
  const { id } = await params;
  try {
    const files = await listLeadPdfs(createAdminClient(), id);
    return NextResponse.json({ files });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not list files";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await authenticateSession(request);
  if (!auth.authenticated) return unauthorizedResponse(auth.error);
  const { id } = await params;
  const supabase = createAdminClient();
  const { data: lead, error: lookupError } = await supabase.from("leads").select("id").eq("id", id).maybeSingle();
  if (lookupError) return NextResponse.json({ error: lookupError.message }, { status: 500 });
  if (!lead) return NextResponse.json({ error: "Lead not found" }, { status: 404 });

  const form = await request.formData().catch(() => null);
  const file = form?.get("file");
  if (!(file instanceof File)) return NextResponse.json({ error: "file is required" }, { status: 400 });
  if (file.size <= 0 || file.size > MAX_LEAD_FILE_BYTES) {
    return NextResponse.json({ error: "Upload a PDF up to 4 MB" }, { status: 400 });
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (!sniffLeadPdf(bytes)) {
    return NextResponse.json({ error: "Upload a PDF up to 4 MB" }, { status: 400 });
  }
  try {
    const stored = await storeLeadPdf(supabase, {
      leadId: id,
      bytes,
      filename: safeImageFilename(file.name),
      createdBy: "human",
    });
    return NextResponse.json({ file: stored }, { status: 201 });
  } catch (error) {
    const message = error instanceof Error ? error.message : "PDF upload failed";
    const status = /not ready|bucket|migration/i.test(message) ? 503 : 400;
    return NextResponse.json({ error: message }, { status });
  }
}
