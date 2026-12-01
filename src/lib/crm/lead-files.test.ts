import assert from "node:assert/strict";
import test from "node:test";
import { MAX_LEAD_IMAGE_BYTES } from "./lead-images.ts";
import {
  MAX_LEAD_FILE_BYTES,
  auditAttachmentFilename,
  emailSendActivity,
  leadIdFromFilesPath,
  parseAttachAudit,
  resendAttachments,
  sniffLeadPdf,
} from "./lead-files.ts";

function bytes(...values: number[]): Uint8Array {
  const out = new Uint8Array(16);
  values.forEach((value, index) => {
    out[index] = value;
  });
  return out;
}

test("lead PDFs share the 4 MB stills cap and accept a PDF header only", () => {
  assert.equal(MAX_LEAD_FILE_BYTES, MAX_LEAD_IMAGE_BYTES);
  assert.equal(sniffLeadPdf(bytes(0x25, 0x50, 0x44, 0x46, 0x2d)), "application/pdf");
  assert.equal(sniffLeadPdf(bytes(0x89, 0x50, 0x4e, 0x47)), null);
  assert.equal(sniffLeadPdf(new Uint8Array([0x25, 0x50, 0x44, 0x46])), null);
  const huge = new Uint8Array(MAX_LEAD_FILE_BYTES + 1);
  huge.set([0x25, 0x50, 0x44, 0x46, 0x2d]);
  assert.equal(sniffLeadPdf(huge), null);
});

test("assistant file paths require a lead uuid", () => {
  assert.equal(
    leadIdFromFilesPath("/api/assistant/leads/11111111-1111-4111-8111-111111111111/files"),
    "11111111-1111-4111-8111-111111111111"
  );
  assert.equal(leadIdFromFilesPath("/api/assistant/leads/nope/files"), null);
  assert.equal(leadIdFromFilesPath("/api/assistant/leads/11111111-1111-4111-8111-111111111111/images"), null);
});

test("audit attachment filename is the firm plus brand-audit.pdf", () => {
  assert.equal(auditAttachmentFilename("North Ledger"), "North-Ledger-brand-audit.pdf");
  assert.equal(auditAttachmentFilename("  Acme & Co. "), "Acme-Co-brand-audit.pdf");
  assert.equal(auditAttachmentFilename("Müller Studio"), "Muller-Studio-brand-audit.pdf");
  assert.equal(auditAttachmentFilename("../etc/passwd"), "etc-passwd-brand-audit.pdf");
  assert.equal(auditAttachmentFilename(""), "Client-brand-audit.pdf");
  assert.equal(auditAttachmentFilename(null), "Client-brand-audit.pdf");
  assert.equal(auditAttachmentFilename("A".repeat(80)).length < 80, true);
});

test("send accepts only the attach_audit boolean", () => {
  assert.deepEqual(parseAttachAudit({ subject: "Hello" }), { ok: true, attach: false });
  assert.deepEqual(parseAttachAudit({ attach_audit: true }), { ok: true, attach: true });
  assert.deepEqual(parseAttachAudit({ attach_audit: false }), { ok: true, attach: false });
  assert.equal(parseAttachAudit({ attach_audit: "true" }).ok, false);
  for (const key of ["attachment_url", "file_url", "attachments", "data_base64", "content", "path", "url"]) {
    const parsed = parseAttachAudit({ [key]: "https://example.com/secret.pdf", attach_audit: true });
    assert.equal(parsed.ok, false);
  }
});

test("Resend attachments are base64 content for that file and never a URL path", () => {
  const payload = resendAttachments({
    filename: "North-Ledger-brand-audit.pdf",
    contentBase64: Buffer.from("%PDF-1.4").toString("base64"),
    contentType: "application/pdf",
  });
  assert.ok(payload);
  assert.equal(payload.length, 1);
  assert.equal(payload[0].filename, "North-Ledger-brand-audit.pdf");
  assert.equal(payload[0].content_type, "application/pdf");
  assert.equal("path" in payload[0], false);
  assert.equal(Buffer.from(payload[0].content, "base64").toString(), "%PDF-1.4");
  assert.equal(resendAttachments(null), undefined);
  assert.throws(() =>
    resendAttachments({
      filename: "North-Ledger-brand-audit.pdf",
      contentBase64: "https://example.com/audit.pdf",
      contentType: "application/pdf",
    })
  );
});

test("safe mode records that the attachment would have been included", () => {
  const simulated = emailSendActivity({
    subject: "Your audit",
    simulated: true,
    sendId: "send-1",
    workflowId: null,
    attachmentFilename: "North-Ledger-brand-audit.pdf",
  });
  assert.equal(simulated.title, "Simulated (safe mode): Your audit");
  assert.equal(simulated.body, "Attachment would have been included: North-Ledger-brand-audit.pdf");
  assert.equal(simulated.data.attachment_filename, "North-Ledger-brand-audit.pdf");
  assert.equal(simulated.data.attachment_would_have_been_included, true);
  assert.equal(simulated.data.simulated, true);

  const sent = emailSendActivity({
    subject: "Your audit",
    simulated: false,
    sendId: "send-2",
    resendId: "re_1",
    attachmentFilename: "North-Ledger-brand-audit.pdf",
  });
  assert.equal(sent.data.attachment_filename, "North-Ledger-brand-audit.pdf");
  assert.equal(sent.data.attachment_included, true);
  assert.equal(sent.body, "Attached North-Ledger-brand-audit.pdf");
  assert.equal("attachment_would_have_been_included" in sent.data, false);

  const plain = emailSendActivity({ subject: "Hello", simulated: false, sendId: "send-3", resendId: "re_2" });
  assert.equal(plain.body, null);
  assert.equal("attachment_filename" in plain.data, false);
  assert.deepEqual(plain.data, { send_id: "send-3", workflow_id: undefined, resend_id: "re_2" });
});
