import { createServerFn } from "@tanstack/react-start";
import { createClient } from "@supabase/supabase-js";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { defaultContent, mergeContent, type SiteContent } from "@/lib/content";

const SITE_CONTENT_CACHE_TTL_MS = 60_000;
const SITE_CONTENT_ERROR_CACHE_TTL_MS = 10_000;
const SITE_CONTENT_TIMEOUT_MS = 1_500;

let siteContentCache:
  | {
      content: SiteContent;
      expiresAt: number;
    }
  | undefined;
let siteContentRefresh: Promise<SiteContent> | undefined;

function publicClient() {
  const key = process.env["SUPABASE_PUBLISHABLE_KEY"]!;
  return createClient(process.env["SUPABASE_URL"]!, key, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: (input, init) => {
        const h = new Headers(init?.headers);
        if (key.startsWith("sb_") && h.get("Authorization") === `Bearer ${key}`) {
          h.delete("Authorization");
        }
        h.set("apikey", key);
        return fetch(input, { ...init, headers: h });
      },
    },
  });
}

async function loadSiteContent(): Promise<SiteContent> {
  try {
    const { data, error } = await publicClient()
      .from("site_content")
      .select("key, data")
      .abortSignal(AbortSignal.timeout(SITE_CONTENT_TIMEOUT_MS));

    if (error) throw error;
    if (!data) throw new Error("Supabase returned no site content.");

    const content = mergeContent(data as { key: string; data: unknown }[]);
    siteContentCache = {
      content,
      expiresAt: Date.now() + SITE_CONTENT_CACHE_TTL_MS,
    };
    return content;
  } catch (error) {
    console.error(
      "[Site content] Failed to load from Supabase; using cached/default content.",
      error,
    );
    const content = siteContentCache?.content ?? defaultContent;
    siteContentCache = {
      content,
      expiresAt: Date.now() + SITE_CONTENT_ERROR_CACHE_TTL_MS,
    };
    return content;
  } finally {
    siteContentRefresh = undefined;
  }
}

function refreshSiteContent() {
  if (!siteContentRefresh) {
    siteContentRefresh = loadSiteContent();
  }
  return siteContentRefresh;
}

export const getSiteContent = createServerFn({ method: "GET" }).handler(
  async (): Promise<SiteContent> => {
    if (siteContentCache) {
      if (Date.now() >= siteContentCache.expiresAt) {
        void refreshSiteContent();
      }
      return siteContentCache.content;
    }
    return refreshSiteContent();
  },
);

export const getMyAdminStatus = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { data } = await context.supabase.rpc("has_role", {
      _user_id: context.userId,
      _role: "admin",
    });
    return { isAdmin: data === true };
  });

export const saveSiteSection = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { key: string; data: unknown }) => {
    if (!["about", "contact", "companies", "projects"].includes(input.key)) {
      throw new Error("Unknown section");
    }
    return input;
  })
  .handler(async ({ data, context }) => {
    const { error } = await context.supabase
      .from("site_content")
      .upsert(
        { key: data.key, data: data.data as never, updated_at: new Date().toISOString() },
        { onConflict: "key" },
      );
    if (error) throw new Error(error.message);
    return { ok: true };
  });
