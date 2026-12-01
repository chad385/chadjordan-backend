import { NextRequest, NextResponse } from "next/server";
import { authenticateSession, unauthorizedResponse } from "@/lib/api/auth";
import { auditAttachmentFilename } from "@/lib/crm/lead-files";
import { signedUrlForLeadPdf } from "@/lib/crm/lead-file-store";
import { createAdminClient } from "@/lib/supabase/server";

/**
 * Session-only redirect to a short-lived signed URL for this lead's PDF.
 * `?download=1` sets the download filename to <Firm>-brand-audit.pdf.
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string; fileId: string }> }
) {
  const auth = await authenticateSession(request);
  if (!auth.authenticated) return unauthorizedResponse(auth.error);
  const { id, fileId } = await params;
  const supabase = createAdminClient();
  try {
    const download = request.nextUrl.searchParams.get("download") === "1";
    let downloadName: string | null = null;
    if (download) {
      const { data: lead, error } = await supabase.from("leads").select("company").eq("id", id).maybeSingle();
      if (error) return NextResponse.json({ error: error.message }, { status: 500 });
      downloadName = auditAttachmentFilename(lead?.company);
    }
    const url = await signedUrlForLeadPdf(supabase, id, fileId, downloadName);
    if (!url) return new Response("Not found", { status: 404 });
    return new NextResponse(null, {
      status: 302,
      headers: {
        Location: url,
        "Cache-Control": "private, no-store",
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "The PDF could not be opened";
    const status = /not ready|bucket|migration/i.test(message) ? 503 : 500;
    return new Response(message, { status });
  }
}
