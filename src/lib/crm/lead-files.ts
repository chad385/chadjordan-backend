/** Same ceiling as lead stills. Kept here so the client bundle does not import the image decoder. */
export const MAX_LEAD_FILE_BYTES = 4 * 1024 * 1024;
export const MAX_LEAD_PDFS = 8;
export const LEAD_PDF_CONTENT_TYPE = "application/pdf" as const;

export function sniffLeadPdf(bytes: Uint8Array): typeof LEAD_PDF_CONTENT_TYPE | null {
  if (bytes.length < 5 || bytes.length > MAX_LEAD_FILE_BYTES) return null;
  // %PDF-
  if (bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46 && bytes[4] === 0x2d) {
    return LEAD_PDF_CONTENT_TYPE;
  }
  return null;
}

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export function leadIdFromFilesPath(pathname: string): string | null {
  const match = /^\/api\/assistant\/leads\/([^/]+)\/files$/.exec(pathname);
  if (!match || !UUID.test(match[1])) return null;
  return match[1];
}

/** Recipient-facing name. The company is the firm; missing company becomes Client. */
export function auditAttachmentFilename(company: string | null | undefined): string {
  const raw = (company || "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "");
  const firm = raw
    .replace(/[^A-Za-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return `${firm || "Client"}-brand-audit.pdf`;
}

const REJECTED_ATTACHMENT_FIELDS = [
  "attachment_url",
  "file_url",
  "attachments",
  "data_base64",
  "content",
  "path",
  "url",
] as const;

/**
 * The send route accepts a boolean only. A URL, a path, or raw bytes from the
 * client are rejected so the attachment can only be a file already stored for
 * that lead.
 */
export function parseAttachAudit(
  body: Record<string, unknown>
): { ok: true; attach: boolean } | { ok: false; error: string } {
  const present = REJECTED_ATTACHMENT_FIELDS.filter((key) => Object.prototype.hasOwnProperty.call(body, key));
  if (present.length > 0) {
    return {
      ok: false,
      error: "Attach this lead's stored PDF with attach_audit. File URLs and uploaded bytes are not accepted on send.",
    };
  }
  if (!Object.prototype.hasOwnProperty.call(body, "attach_audit")) return { ok: true, attach: false };
  if (typeof body.attach_audit !== "boolean") return { ok: false, error: "attach_audit must be true or false" };
  return { ok: true, attach: body.attach_audit };
}

export interface CrmEmailAttachment {
  filename: string;
  contentBase64: string;
  contentType: typeof LEAD_PDF_CONTENT_TYPE;
}

/** Resend attachment object. `content` is base64 bytes. `path` is never set. */
export function resendAttachments(
  attachment: CrmEmailAttachment | null | undefined
): { filename: string; content: string; content_type: typeof LEAD_PDF_CONTENT_TYPE }[] | undefined {
  if (!attachment) return undefined;
  if (attachment.contentType !== LEAD_PDF_CONTENT_TYPE) {
    throw new Error("Only a PDF stored for this lead can be attached");
  }
  if (
    !attachment.filename ||
    attachment.filename.includes("/") ||
    attachment.filename.includes("\\") ||
    attachment.filename.includes("..") ||
    !attachment.filename.endsWith(".pdf")
  ) {
    throw new Error("Attachment filename must be a PDF name");
  }
  const content = attachment.contentBase64.trim();
  if (!content || /^https?:\/\//i.test(content) || content.includes("://") || !/^[A-Za-z0-9+/=\s]+$/.test(content)) {
    throw new Error("Email attachments must be stored file bytes");
  }
  return [{ filename: attachment.filename, content, content_type: LEAD_PDF_CONTENT_TYPE }];
}

export function emailSendActivity(input: {
  subject: string;
  simulated: boolean;
  sendId?: string;
  workflowId?: string | null;
  resendId?: string;
  attachmentFilename?: string | null;
}): { title: string; body: string | null; data: Record<string, unknown> } {
  const data: Record<string, unknown> = {
    send_id: input.sendId,
    workflow_id: input.workflowId,
  };
  if (input.simulated) data.simulated = true;
  else data.resend_id = input.resendId;
  if (input.attachmentFilename) {
    data.attachment_filename = input.attachmentFilename;
    if (input.simulated) data.attachment_would_have_been_included = true;
    else data.attachment_included = true;
  }
  return {
    title: input.simulated ? `Simulated (safe mode): ${input.subject}` : `Email sent: ${input.subject}`,
    body: input.attachmentFilename
      ? input.simulated
        ? `Attachment would have been included: ${input.attachmentFilename}`
        : `Attached ${input.attachmentFilename}`
      : null,
    data,
  };
}
