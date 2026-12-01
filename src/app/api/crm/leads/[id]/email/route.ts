/**
 * POST /api/crm/leads/[id]/email — one-off email to this lead through the
 * normal CRM engine: merge tags render, suppression and safe mode apply, and
 * the send lands in email_sends and on the lead timeline like any other.
 * Body: { subject, body_md, preheader?, attach_audit? }
 * attach_audit reads this lead's newest stored PDF. URLs are not accepted.
 */
import { NextRequest, NextResponse } from "next/server";
import { authenticateSessionOrApiKey, unauthorizedResponse } from "@/lib/api/auth";
import { createAdminClient } from "@/lib/supabase/server";
import { sendCrmEmail } from "@/lib/crm/email";
import { attachmentFromPdf, readLatestLeadPdf } from "@/lib/crm/lead-file-store";
import { parseAttachAudit } from "@/lib/crm/lead-files";
import type { Lead } from "@/lib/crm/types";

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await authenticateSessionOrApiKey(request);
  if (!auth.authenticated) return unauthorizedResponse(auth.error);

  const { id } = await params;
  const parsedBody = await request.json().catch(() => null);
  if (!parsedBody || typeof parsedBody !== "object" || Array.isArray(parsedBody)) {
    return NextResponse.json({ error: "Expected a JSON object" }, { status: 400 });
  }
  const body = parsedBody as Record<string, unknown>;
  const subject = typeof body.subject === "string" ? body.subject.trim() : "";
  const bodyMd = typeof body.body_md === "string" ? body.body_md.trim() : "";
  if (!subject || !bodyMd) {
    return NextResponse.json({ error: "subject and body_md are required" }, { status: 400 });
  }
  const attach = parseAttachAudit(body);
  if (!attach.ok) return NextResponse.json({ error: attach.error }, { status: 400 });

  const supabase = createAdminClient();
  const { data: lead, error } = await supabase.from("leads").select("*").eq("id", id).maybeSingle();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (!lead) return NextResponse.json({ error: "Lead not found" }, { status: 404 });

  let attachment = null;
  if (attach.attach) {
    try {
      const pdf = await readLatestLeadPdf(supabase, id);
      if (!pdf) {
        return NextResponse.json({ error: "This lead has no audit PDF to attach" }, { status: 400 });
      }
      attachment = attachmentFromPdf(pdf.bytes, (lead as Lead).company);
      if (!attachment) {
        return NextResponse.json({ error: "The stored audit file is not a PDF" }, { status: 400 });
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : "The audit PDF could not be read";
      const status = /not ready|bucket|migration/i.test(message) ? 503 : 400;
      return NextResponse.json({ error: message }, { status });
    }
  }

  const result = await sendCrmEmail(supabase, {
    lead: lead as Lead,
    subject,
    bodyMd,
    preheader:
      typeof body.preheader === "string" && body.preheader.trim() ? body.preheader.trim() : null,
    actor: auth.mode === "session" ? "human" : `agent:${auth.agent}`,
    attachment,
  });

  if (result.status === "failed") {
    return NextResponse.json({ error: result.error || "Send failed", result }, { status: 502 });
  }
  return NextResponse.json({ result });
}
