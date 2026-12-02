/**
 * Hero required at publish. A valid public featured image is kept. Otherwise
 * the current title, excerpt, and body are scanned, a hero is generated, and
 * it is uploaded to the public media bucket. featured_image_url and
 * og_image_url are both set to that object.
 *
 * article_image_mode is not consulted. Automatic heroes are the default, so a
 * missing row and a stored text_only value still generate. Generation and
 * upload failures throw and leave the article unpublished.
 */

import Anthropic from "@anthropic-ai/sdk";
import OpenAI from "openai";
import type { AdminClient } from "@/lib/crm/types";
import {
  buildImagePrompt,
  composeSubject,
  describeOpenAIError,
  htmlToText,
  pickFraming,
  pickImageSubject,
  renderImage,
  type SubjectPick,
} from "@/lib/content/image";
import { publicationImageProblem } from "@/lib/media/publication";
import { mediaBase, mediaBucket, savePublicImage } from "@/lib/media/public-media";
import { mediaEnvironment } from "@/lib/media/runtime";

const OPENAI_IMAGE_MODEL = process.env.OPENAI_IMAGE_MODEL || "gpt-image-1";
const RECENT_SUBJECTS = 8;

export class PublicationImageError extends Error {
  subject = "";
  framing = "";
  subjectPick: SubjectPick | null = null;

  constructor(message: string) {
    super(message);
    this.name = "PublicationImageError";
  }
}

export function publicationHeroFailureMessage(error: unknown): string {
  const detail = error instanceof Error && error.message
    ? error.message
    : "Hero image generation failed";
  return /not published\.?$/i.test(detail) ? detail : `${detail} The article was not published.`;
}

export interface HeroSource {
  id?: string;
  slug: string;
  title: string;
  excerpt?: string | null;
  body?: string | null;
  featured_image_url?: string | null;
  seo_meta_id?: string | null;
  /** When set, including null, this is used instead of reading seo_meta. */
  og_image_url?: string | null;
  keyword?: string | null;
}

export interface EnsuredHero {
  featured_image_url: string;
  og_image_url: string;
  generated: boolean;
  subject: string;
  framing: string;
  subjectPick: SubjectPick | null;
}

interface ImageSettings {
  imageStyle: string;
  imageAvoid: string;
  imageCompositions: string[];
  imageOpener: string;
}

interface ImageProgress {
  subject?: string;
  framing?: string;
  subjectPick?: SubjectPick | null;
}

function fail(message: string, partial?: ImageProgress): PublicationImageError {
  const error = new PublicationImageError(message);
  if (partial?.subject) error.subject = partial.subject;
  if (partial?.framing) error.framing = partial.framing;
  if (partial?.subjectPick) error.subjectPick = partial.subjectPick;
  return error;
}

async function recentImages(supabase: AdminClient): Promise<{ subjects: string[]; framings: string[] }> {
  const { data, error } = await supabase
    .from("agent_logs")
    .select("output_data")
    .in("action", ["write_article", "regenerate_hero"])
    .order("created_at", { ascending: false })
    .limit(40);
  if (error) throw fail(`Could not read recent hero images: ${error.message}`);
  const subjects: string[] = [];
  const framings: string[] = [];
  for (const row of data || []) {
    const image = (row.output_data as { image?: { subject?: string; framing?: string; error?: string | null } } | null)?.image;
    if (!image?.subject || image.error || subjects.includes(image.subject)) continue;
    subjects.push(image.subject);
    if (image.framing) framings.push(image.framing);
    if (subjects.length >= RECENT_SUBJECTS) break;
  }
  return { subjects, framings };
}

async function loadImageSettings(supabase: AdminClient): Promise<ImageSettings> {
  const { data, error } = await supabase
    .from("brand_context")
    .select("key, category, content")
    .eq("category", "content");
  if (error) throw fail(`Could not read image settings: ${error.message}`);
  const rows = data || [];
  const content = (key: string) => rows.find((row) => row.key === key)?.content?.trim() || "";
  const imageCompositions = (rows.find((row) => row.key === "image_compositions")?.content || "")
    .split("\n")
    .map((line) => line.replace(/^\s*[-*]\s*/, "").trim())
    .filter((line) => line && !line.startsWith("#"));
  return {
    imageStyle: content("image_style"),
    imageAvoid: content("image_avoid"),
    imageCompositions,
    imageOpener: content("image_opener") || "A photograph of",
  };
}

async function currentOg(supabase: AdminClient, article: HeroSource): Promise<string | null> {
  if (article.og_image_url !== undefined) return article.og_image_url;
  if (!article.seo_meta_id) return null;
  const { data, error } = await supabase
    .from("seo_meta")
    .select("og_image_url")
    .eq("id", article.seo_meta_id)
    .maybeSingle();
  if (error) throw fail(`Could not read the social-preview image: ${error.message}`);
  return data?.og_image_url ?? null;
}

async function persistHero(supabase: AdminClient, article: HeroSource, featured: string, og: string): Promise<void> {
  if (!article.id) return;
  const { error } = await supabase
    .from("content_objects")
    .update({ featured_image_url: featured })
    .eq("id", article.id);
  if (error) throw fail(`Could not save the hero image: ${error.message}`);

  if (article.seo_meta_id) {
    const { error: seoError } = await supabase
      .from("seo_meta")
      .update({ og_image_url: og })
      .eq("id", article.seo_meta_id);
    if (seoError) throw fail(`Could not save the social-preview image: ${seoError.message}`);
    return;
  }

  const { data, error: insertError } = await supabase
    .from("seo_meta")
    .insert({
      title: article.title,
      description: article.excerpt ?? null,
      og_image_url: og,
      schema_type: "Article",
      secondary_keywords: [],
    })
    .select("id")
    .single();
  if (insertError || !data) {
    throw fail(`Could not save the social-preview image: ${insertError?.message || "not created"}`);
  }
  const { error: linkError } = await supabase
    .from("content_objects")
    .update({ seo_meta_id: data.id })
    .eq("id", article.id);
  if (linkError) throw fail(`Could not link the social-preview image: ${linkError.message}`);
}

function assertStorage(origin: string): void {
  try {
    const env = mediaEnvironment();
    mediaBucket(env);
    mediaBase(env, origin);
    if (!env.IMAGES) throw new Error("Image optimisation is not configured");
  } catch (error) {
    const detail = error instanceof Error ? error.message : "Public image storage is not ready";
    throw fail(`Hero image storage is not ready: ${detail}`);
  }
}

const kept = (featured: string, og: string): EnsuredHero => ({
  featured_image_url: featured,
  og_image_url: og,
  generated: false,
  subject: "",
  framing: "",
  subjectPick: null,
});

/**
 * Returns the hero URLs to publish. Writes them when the article row already
 * exists. Does not change publication status.
 */
export async function ensurePublicationHero(args: {
  supabase: AdminClient;
  origin: string;
  article: HeroSource;
}): Promise<EnsuredHero> {
  const { supabase, origin, article } = args;
  const featuredProblem = await publicationImageProblem(article.featured_image_url, origin);
  if (!featuredProblem && article.featured_image_url) {
    const og = await currentOg(supabase, article);
    const ogProblem = await publicationImageProblem(og, origin);
    const ogUrl = ogProblem ? article.featured_image_url : (og as string);
    if (ogUrl !== og) await persistHero(supabase, article, article.featured_image_url, ogUrl);
    return kept(article.featured_image_url, ogUrl);
  }

  assertStorage(origin);
  if (!process.env.ANTHROPIC_API_KEY) {
    throw fail("Hero image generation failed: ANTHROPIC_API_KEY is not configured");
  }
  if (!process.env.OPENAI_API_KEY) {
    throw fail("Hero image generation failed: OPENAI_API_KEY is not configured");
  }

  const progress: ImageProgress = {};
  let image: ArrayBuffer;
  try {
    const settings = await loadImageSettings(supabase);
    const recent = await recentImages(supabase);
    progress.subjectPick = await pickImageSubject(new Anthropic(), {
      title: article.title,
      excerpt: article.excerpt || "",
      bodyText: htmlToText(article.body || ""),
      imageStyle: settings.imageStyle,
      opener: settings.imageOpener,
      recent: recent.subjects,
    });
    progress.subject = composeSubject(
      settings.imageOpener,
      progress.subjectPick.concept || `real, ordinary scene connected to "${article.keyword || article.title}"`
    );
    progress.framing = pickFraming(article.slug, settings.imageCompositions, recent.framings);
    image = await renderImage(
      new OpenAI(),
      OPENAI_IMAGE_MODEL,
      buildImagePrompt({
        subject: progress.subject,
        framing: progress.framing,
        imageStyle: settings.imageStyle,
        imageAvoid: settings.imageAvoid,
      }),
      "webp"
    );
  } catch (error) {
    if (error instanceof PublicationImageError) {
      error.subject = error.subject || progress.subject || "";
      error.framing = error.framing || progress.framing || "";
      error.subjectPick = error.subjectPick || progress.subjectPick || null;
      throw error;
    }
    throw fail(`Hero image generation failed: ${describeOpenAIError(error)}`, progress);
  }

  try {
    const saved = await savePublicImage(mediaEnvironment(), image, article.slug, origin);
    await persistHero(supabase, article, saved.url, saved.url);
    return {
      featured_image_url: saved.url,
      og_image_url: saved.url,
      generated: true,
      subject: progress.subject || "",
      framing: progress.framing || "",
      subjectPick: progress.subjectPick || null,
    };
  } catch (error) {
    if (error instanceof PublicationImageError) throw error;
    const detail = error instanceof Error ? error.message : "unknown error";
    throw fail(`Hero image upload failed: ${detail}`, progress);
  }
}
