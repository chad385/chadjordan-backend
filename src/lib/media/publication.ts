import type { AdminClient } from "@/lib/crm/types";
import { MAX_IMAGE_BYTES, mediaBase, mediaBucket, mediaKeyValid } from "./public-media";
import { mediaEnvironment } from "./runtime";

/**
 * Why this address cannot be the published hero, or null when it is a valid
 * public WebP in the configured media bucket. Never fetches an arbitrary URL.
 * A hero is always required. A missing or text-only imagery preference does
 * not waive the check.
 */
export async function publicationImageProblem(url: string | null | undefined, origin: string): Promise<string | null> {
  if (!url) return "This article needs a hero image before it can be published.";
  try {
    const env = mediaEnvironment();
    const base = mediaBase(env, origin) + "/";
    if (!url.startsWith(base)) return "Move this article image to the configured R2 media address before publishing";
    const key = url.slice(base.length);
    if (!mediaKeyValid(key) || key.startsWith("public/probe/")) return "Invalid public article image address";
    const object = await mediaBucket(env).head(key);
    if (!object || object.size > MAX_IMAGE_BYTES || object.httpMetadata?.contentType !== "image/webp") {
      return "Article image is missing or fails the optimised image limit";
    }
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : "Article image could not be verified";
  }
}

/** Validate before changing draft status; never fetch an arbitrary supplied URL. */
export async function verifyPublicationImage(supabase: AdminClient, url: string | null | undefined, origin: string): Promise<void> {
  void supabase;
  const problem = await publicationImageProblem(url, origin);
  if (problem) throw new Error(problem);
}
