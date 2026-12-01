import type { AdminClient } from "@/lib/crm/types";
import { LEAD_STILLS_BUCKET } from "@/lib/crm/lead-images";
import {
  LEAD_PDF_CONTENT_TYPE,
  MAX_LEAD_PDFS,
  auditAttachmentFilename,
  sniffLeadPdf,
  type CrmEmailAttachment,
} from "@/lib/crm/lead-files";

export interface StoredLeadPdf {
  id: string;
  content_type: string;
  byte_size: number;
  filename: string | null;
  created_by: string;
  created_at: string;
}

const PDF_NOT_READY =
  "Lead file storage is not ready. Create the private lead-stills bucket by running migration 004, then run migration 006 if the bucket blocks PDFs.";

export async function storeLeadPdf(
  supabase: AdminClient,
  input: { leadId: string; bytes: Uint8Array; filename: string | null; createdBy: string }
): Promise<StoredLeadPdf> {
  if (sniffLeadPdf(input.bytes) !== LEAD_PDF_CONTENT_TYPE) {
    throw new Error("Upload a PDF up to 4 MB");
  }
  const { count, error: countError } = await supabase
    .from("lead_images")
    .select("id", { count: "exact", head: true })
    .eq("lead_id", input.leadId)
    .eq("content_type", LEAD_PDF_CONTENT_TYPE);
  if (countError) throw new Error(countError.message);
  if ((count || 0) >= MAX_LEAD_PDFS) {
    throw new Error(`This lead already has ${MAX_LEAD_PDFS} PDFs`);
  }

  const id = crypto.randomUUID();
  const storageKey = `${input.leadId}/${id}.pdf`;
  const uploaded = await supabase.storage.from(LEAD_STILLS_BUCKET).upload(storageKey, input.bytes, {
    contentType: LEAD_PDF_CONTENT_TYPE,
    upsert: false,
  });
  if (uploaded.error) {
    const message = uploaded.error.message;
    throw new Error(
      /bucket not found|not found/i.test(message)
        ? PDF_NOT_READY
        : /mime|content.type|not supported/i.test(message)
          ? "This bucket is not accepting PDFs. Run migration 006 in the Supabase SQL editor."
          : message
    );
  }

  const { data, error } = await supabase
    .from("lead_images")
    .insert({
      id,
      lead_id: input.leadId,
      storage_key: storageKey,
      content_type: LEAD_PDF_CONTENT_TYPE,
      byte_size: input.bytes.byteLength,
      filename: input.filename,
      created_by: input.createdBy,
    })
    .select("id, content_type, byte_size, filename, created_by, created_at")
    .single();
  if (error || !data) {
    await supabase.storage.from(LEAD_STILLS_BUCKET).remove([storageKey]);
    throw new Error(error?.message || "PDF record was not saved");
  }
  return data;
}

export async function listLeadPdfs(supabase: AdminClient, leadId: string): Promise<StoredLeadPdf[]> {
  const { data, error } = await supabase
    .from("lead_images")
    .select("id, content_type, byte_size, filename, created_by, created_at")
    .eq("lead_id", leadId)
    .eq("content_type", LEAD_PDF_CONTENT_TYPE)
    .order("created_at", { ascending: false });
  if (error) throw new Error(error.message);
  return data || [];
}

const SIGNED_URL_SECONDS = 15 * 60;

/**
 * Short-lived URL for a PDF that belongs to this lead. The storage key never
 * leaves the server. `downloadName` sets Content-Disposition on the signed URL.
 */
export async function signedUrlForLeadPdf(
  supabase: AdminClient,
  leadId: string,
  fileId: string,
  downloadName?: string | null
): Promise<string | null> {
  const { data: row, error } = await supabase
    .from("lead_images")
    .select("storage_key, content_type")
    .eq("id", fileId)
    .eq("lead_id", leadId)
    .eq("content_type", LEAD_PDF_CONTENT_TYPE)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!row) return null;
  const signed = await supabase.storage.from(LEAD_STILLS_BUCKET).createSignedUrl(
    row.storage_key,
    SIGNED_URL_SECONDS,
    downloadName ? { download: downloadName } : undefined
  );
  if (signed.error || !signed.data?.signedUrl) {
    const detail = signed.error?.message || "";
    throw new Error(/bucket not found|not found/i.test(detail) ? PDF_NOT_READY : detail || "Could not create a signed URL");
  }
  return signed.data.signedUrl;
}

export async function readLatestLeadPdf(
  supabase: AdminClient,
  leadId: string
): Promise<{ id: string; bytes: Uint8Array } | null> {
  const { data: row, error } = await supabase
    .from("lead_images")
    .select("id, storage_key, byte_size, content_type")
    .eq("lead_id", leadId)
    .eq("content_type", LEAD_PDF_CONTENT_TYPE)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!row) return null;
  const downloaded = await supabase.storage.from(LEAD_STILLS_BUCKET).download(row.storage_key);
  if (downloaded.error || !downloaded.data) {
    throw new Error(
      downloaded.error && /bucket not found|not found/i.test(downloaded.error.message)
        ? PDF_NOT_READY
        : downloaded.error?.message || "The audit PDF could not be read"
    );
  }
  const bytes = new Uint8Array(await downloaded.data.arrayBuffer());
  if (sniffLeadPdf(bytes) !== LEAD_PDF_CONTENT_TYPE) {
    throw new Error("The stored audit file is not a PDF");
  }
  return { id: row.id, bytes };
}

export function attachmentFromPdf(bytes: Uint8Array, company: string | null | undefined): CrmEmailAttachment | null {
  if (sniffLeadPdf(bytes) !== LEAD_PDF_CONTENT_TYPE) return null;
  return {
    filename: auditAttachmentFilename(company),
    contentBase64: Buffer.from(bytes).toString("base64"),
    contentType: LEAD_PDF_CONTENT_TYPE,
  };
}
