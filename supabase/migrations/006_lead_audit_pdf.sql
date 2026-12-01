-- Let the private lead-stills bucket store a client-facing audit PDF.
-- Lead files stay in `lead_images` (migration 004). This file does not add a
-- table. PNG, JPG, and WebP stills are unchanged.
--
-- Run in the Supabase SQL editor (Dashboard → SQL → New query) after
-- 005_crm_hardening.sql, before using PDF upload or the email attachment.
-- Safe to run more than once.
--
-- A bucket created only by migration 004 has allowed_mime_types = null and
-- file_size_limit = null. In that state this file changes no rows, and a 4 MB
-- PDF upload already works. Run it anyway: if an allow-list or a size cap was
-- set later, this adds application/pdf and raises a cap that is under 4 MB.

update storage.buckets
set allowed_mime_types = allowed_mime_types || array['application/pdf']
where id = 'lead-stills'
  and allowed_mime_types is not null
  and not ('application/pdf' = any (allowed_mime_types));

update storage.buckets
set file_size_limit = 4194304
where id = 'lead-stills'
  and file_size_limit is not null
  and file_size_limit < 4194304;

comment on table lead_images is
  'Private lead files in the lead-stills bucket. Images are PNG, JPG, or WebP. application/pdf is the audit one-pager. The bucket stays private. The dashboard serves images through an authenticated route and PDFs through a short-lived signed URL.';
