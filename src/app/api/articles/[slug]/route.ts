import { verifyPublicationImage } from "@/lib/media/publication";
import { ensurePublicationHero, publicationHeroFailureMessage } from "@/lib/content/ensure-hero";
/**
 * GET /api/articles/[slug] — Fetch a single article
 * PATCH /api/articles/[slug] — Update an article
 */

import { NextRequest, NextResponse } from "next/server";
import { authenticateSession, unauthorizedResponse } from "@/lib/api/auth";
import { createAdminClient } from "@/lib/supabase/server";


export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ slug: string }> }
) {
  const auth = await authenticateSession(request);
  if (!auth.authenticated) return unauthorizedResponse(auth.error);

  const { slug } = await params;
  const supabase = createAdminClient();

  const { data, error } = await supabase
    .from("content_objects")
    .select("*, seo_meta(*)")
    .eq("slug", slug)
    .single();

  if (error || !data) {
    return NextResponse.json({ error: "Article not found" }, { status: 404 });
  }

  return NextResponse.json(data);
}

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ slug: string }> }
) {
  const auth = await authenticateSession(request);
  if (!auth.authenticated) return unauthorizedResponse(auth.error);

  const { slug } = await params;
  const body = await request.json();
  const supabase = createAdminClient();

  // Separate SEO fields from content fields
  const { seo: seoInput, ...contentFields } = body;
  let seo = seoInput;

  if (contentFields.status === "published") {
    const { data: current } = await supabase
      .from("content_objects")
      .select("id, slug, title, excerpt, body, featured_image_url, seo_meta_id")
      .eq("slug", slug)
      .single();
    if (!current) return NextResponse.json({ error: "Article not found" }, { status: 404 });
    try {
      const hero = await ensurePublicationHero({
        supabase,
        origin: request.nextUrl.origin,
        article: {
          id: current.id,
          slug: current.slug,
          title: typeof contentFields.title === "string" ? contentFields.title : current.title,
          excerpt: contentFields.excerpt !== undefined ? contentFields.excerpt as string | null : current.excerpt,
          body: contentFields.body !== undefined ? contentFields.body as string | null : current.body,
          featured_image_url: contentFields.featured_image_url !== undefined
            ? contentFields.featured_image_url as string | null
            : current.featured_image_url,
          seo_meta_id: current.seo_meta_id,
          ...(seo && Object.prototype.hasOwnProperty.call(seo, "og_image_url")
            ? { og_image_url: seo.og_image_url as string | null }
            : {}),
        },
      });
      contentFields.featured_image_url = hero.featured_image_url;
      seo = { ...(seo ?? {}), og_image_url: hero.og_image_url };
      await verifyPublicationImage(supabase, hero.featured_image_url, request.nextUrl.origin);
      await verifyPublicationImage(supabase, hero.og_image_url, request.nextUrl.origin);
    } catch (error) {
      return NextResponse.json({ error: publicationHeroFailureMessage(error) }, { status: 409 });
    }
  }

  // If publishing, set published_at
  if (contentFields.status === "published" && !contentFields.published_at) {
    contentFields.published_at = new Date().toISOString();
  }

  // Update content object
  const { data: article, error: contentError } = await supabase
    .from("content_objects")
    .update(contentFields)
    .eq("slug", slug)
    .select("*, seo_meta(*)")
    .single();

  if (contentError || !article) {
    return NextResponse.json(
      { error: `Update failed: ${contentError?.message || "not found"}` },
      { status: contentError ? 500 : 404 }
    );
  }

  // Sync calendar entry status when article status changes
  if (contentFields.status) {
    await supabase
      .from("content_calendar")
      .update({ status: contentFields.status })
      .eq("content_object_id", article.id);
  }

  // Update SEO meta if provided
  if (seo && article.seo_meta_id) {
    await supabase
      .from("seo_meta")
      .update(seo)
      .eq("id", article.seo_meta_id);

    // Re-fetch with updated seo_meta
    const { data: updated } = await supabase
      .from("content_objects")
      .select("*, seo_meta(*)")
      .eq("slug", slug)
      .single();

    if (updated) {
      return NextResponse.json(updated);
    }
  }

  return NextResponse.json(article);
}
