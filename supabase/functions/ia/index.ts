// Fonction « ia » partagée (Mijonote, QG Business…) : garde la clé de l'IA côté serveur.
// 16/12/2026 (version 12) : choix de Tullio = Claude pour les textes (Claude Haiku 5.5, crédits API offerts par son forfait Max),
//   Gemini pour la recherche web (5 000 recherches Google offertes par mois) et en secours si Claude ne répond pas
//   (crédits du mois épuisés, saturation, refus). Option « qualite: true » = Claude Sonnet 5.5, pour un texte soigné (CV final).
// 16/12/2026 (version 13) : Jobolino passe par ici (fin de la clé Anthropic gardée sur le téléphone).
//   - images : base64 JPEG comme avant, ou adresse « data:image/png;base64,… » (le type est repris) ;
//   - textes jusqu'à 80 000 caractères (CV + annonce + fiche) ;
//   - « qualite » limité par adresse IP et par jour (IA_QUALITE_JOUR, 60 par défaut) : au-delà, Claude Haiku répond ;
//   - modèle soigné en effort « medium » et un délai total sous les 150 s de Supabase (sinon la fonction est coupée) ;
//   - la réponse dit si le texte a été coupé faute de place (truncated: true).
// 17/12/2026 (version 14) : choix de Tullio = Claude Opus 5.5 pour les textes soignés (« qualite » : CV et lettres de Jobolino)
//   au lieu de Sonnet. Modèle changeable sans toucher au code : secret IA_MODELE_QUALITE.
import Anthropic from "npm:@anthropic-ai/sdk@1";
// Appel : POST { prompt, images?, web?, rapide?, qualite? } avec l'en-tête apikey -> { text, truncated? } ; sinon { error }.
// « rapide » (ajouté le 2026-11-25 pour les descriptions des photos d'étapes de Mijonote) : un petit travail de fond où la vitesse compte.
//   On commence par le modèle léger (c'est lui qui répond, en une à deux secondes), aucun essai n'attend plus de RAPIDE_MS,
//   et le tout ne dépasse pas RAPIDE_TOTAL_MS : un modèle qui ne répond pas ne bloque plus les suivants. Raison : le 2026-11-25,
//   des appels sont restés 150 secondes sans réponse (jusqu'à l'arrêt de la fonction) parce qu'un des premiers modèles ne répondait pas.
//   Sans « rapide », rien ne change pour l'appelant : mêmes modèles, même ordre, pas de délai.
// Version 14 en ligne (déployée le 2026-12-17).
const cors = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "apikey, authorization, content-type, x-client-info",
  "access-control-allow-methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "content-type": "application/json" } });

// Garde (ajoutée le 2026-11-26, contrôle de sécurité) : seules tes applis peuvent appeler la fonction
// (sites tulliodisegni-art.github.io, applis mobiles Capacitor, tests en local), et chaque adresse IP a un plafond par jour,
// pour qu'un inconnu qui récupère l'adresse ne puisse pas épuiser le quota gratuit. Si le compteur ne répond pas, on laisse passer.
const ORIGINES = [/^https:\/\/tulliodisegni-art\.github\.io$/, /^capacitor:\/\/localhost$/, /^https?:\/\/localhost(:\d+)?$/, /^https?:\/\/127\.0\.0\.1(:\d+)?$/];
const PLAFOND_JOUR = Number(Deno.env.get("IA_PLAFOND_JOUR")) || 300;
const QUALITE_JOUR = Number(Deno.env.get("IA_QUALITE_JOUR")) || 60;
async function garde(req: Request, fn: string, max: number, sansOrigine = false): Promise<"origine" | "quota" | null> {
  const origine = req.headers.get("origin") || "";
  if (!sansOrigine && !ORIGINES.some((r) => r.test(origine))) {
    console.log(JSON.stringify({ garde: "origine refusée", origine: origine.slice(0, 80) }));
    return "origine";
  }
  const ip = (req.headers.get("x-forwarded-for") || "").split(",")[0].trim() || "?";
  const sr = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  const url = Deno.env.get("SUPABASE_URL") || "";
  if (!sr || !url) return null;
  try {
    const r = await fetch(`${url}/rest/v1/rpc/fn_quota_hit`, {
      method: "POST",
      headers: { apikey: sr, ...(sr.startsWith("eyJ") ? { authorization: `Bearer ${sr}` } : {}), "content-type": "application/json" },
      body: JSON.stringify({ p_ip: ip, p_fn: fn, p_max: max }),
    });
    if (r.ok && (await r.json()) === false) {
      console.log(JSON.stringify({ garde: "plafond du jour atteint", fn }));
      return "quota";
    }
  } catch { /* compteur indisponible : on laisse passer */ }
  return null;
}

// 16/12/2026 (version 11 en ligne) : compte Gemini passé en payant -> Flash-Lite seulement, le moins cher d'abord
// (3.5 Flash-Lite 0,30 $ / 2,50 $ le million de jetons). Plus de « gemini-flash-latest » (= 3.8 Flash, prix doublé au 01/01/2027).
const MODELS = ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite", "gemini-flash-lite-latest", "gemini-2.5-flash-lite"];
const RAPIDE = MODELS;
const RAPIDE_MS = 12000; // un essai
const RAPIDE_TOTAL_MS = 26000; // tous les essais (Mijonote, de son côté, n'attend pas plus de 30 secondes)

// Une image : base64 (JPEG) ou « data:image/png;base64,… ». Types acceptés par Claude et Gemini.
const TYPES_IMAGE = ["image/jpeg", "image/png", "image/gif", "image/webp"] as const;
type TypeImage = typeof TYPES_IMAGE[number];
function lireImage(d: unknown): { type: TypeImage; data: string } {
  const s = String(d || "");
  const m = s.match(/^data:([^;,]+)[^,]*,/);
  const t = (m ? m[1].toLowerCase() : "image/jpeg") as TypeImage;
  return { type: TYPES_IMAGE.includes(t) ? t : "image/jpeg", data: m ? s.slice(m[0].length) : s };
}

async function gemini(key: string, prompt: string, images: string[], web: boolean, rapide = false) {
  const parts = [
    ...images.map(lireImage).map((i) => ({ inline_data: { mime_type: i.type, data: i.data } })),
    { text: prompt },
  ];
  const limit = Number(Deno.env.get("IA_RAPIDE_MS")) || RAPIDE_MS;
  const until = Date.now() + (Number(Deno.env.get("IA_RAPIDE_TOTAL_MS")) || RAPIDE_TOTAL_MS);
  let last = "";
  for (const model of rapide ? RAPIDE : MODELS) {
    let r: Response, res: any;
    try {
      let signal: AbortSignal | undefined;
      if (rapide) {
        const left = until - Date.now();
        if (left < Math.min(3000, limit)) { last = last || "pas de réponse dans les temps"; break; }
        signal = AbortSignal.timeout(Math.min(limit, left));
      }
      r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        method: "POST",
        ...(signal ? { signal } : {}),
        headers: { "x-goog-api-key": key, "content-type": "application/json" },
        body: JSON.stringify({
          contents: [{ role: "user", parts }],
          ...(web ? { tools: [{ google_search: {} }, { url_context: {} }] } : {}),
        }),
      });
      res = await r.json();
    } catch (e) {
      if (!rapide) throw e;
      // ce modèle ne répond pas (ou sa réponse est illisible) : on passe au suivant
      last = `${model} : pas de réponse`;
      console.log(JSON.stringify({ model, rapide: true, sans_reponse: String((e as Error)?.name || e) }));
      continue;
    }
    if (r.ok) {
      const c = res.candidates?.[0];
      const text = (c?.content?.parts || []).filter((p: any) => !p.thought).map((p: any) => p.text || "").join("");
      console.log(JSON.stringify({ model, prompt: prompt.length, text: text.length, fin: c?.finishReason, block: res.promptFeedback?.blockReason, ...(rapide ? { rapide: true } : {}) }));
      if (text.trim()) return text;
      last = `réponse vide (${c?.finishReason || res.promptFeedback?.blockReason || "?"})`;
      continue;
    }
    last = res?.error?.message || `erreur ${r.status}`;
    // pour comprendre pourquoi un modèle est sauté (saturé, retiré…) : le statut et le début du message de Google (la clé n'y figure jamais)
    console.log(JSON.stringify({ model, erreur: r.status, raison: res?.error?.status, message: String(res?.error?.message || "").slice(0, 160), ...(rapide ? { rapide: true } : {}) }));
    if (![400, 404, 429, 500, 503].includes(r.status)) break;
  }
  throw new Error(last);
}

// Claude (secret ANTHROPIC_API_KEY). Renvoie null si Claude n'a pas pu répondre : la fonction passe alors à Gemini.
const HAIKU = "claude-haiku-5-5";
const QUALITE = Deno.env.get("IA_MODELE_QUALITE") || "claude-opus-5-5";
let client: Anthropic | null = null;
async function claude(prompt: string, images: string[], rapide: boolean, qualite: boolean): Promise<{ text: string; truncated: boolean } | null> {
  const apiKey = Deno.env.get("ANTHROPIC_API_KEY");
  if (!apiKey) return null;
  client ??= new Anthropic({ apiKey });
  const model = qualite ? QUALITE : HAIKU;
  try {
    // Délai total sous les 150 s de Supabase, en gardant de quoi laisser Gemini répondre en secours
    const res = await client.messages.create({
      model,
      max_tokens: 16000,
      output_config: { effort: rapide ? "low" : "medium" },
      messages: [{
        role: "user",
        content: [
          ...images.map(lireImage).map((i) => ({
            type: "image" as const,
            source: { type: "base64" as const, media_type: i.type, data: i.data },
          })),
          { type: "text" as const, text: prompt },
        ],
      }],
    }, rapide ? { timeout: 12_000, maxRetries: 0 } : { timeout: 100_000, maxRetries: 1, signal: AbortSignal.timeout(105_000) });
    const text = res.content.filter((b) => b.type === "text").map((b) => (b as { text: string }).text).join("");
    console.log(JSON.stringify({ model, fin: res.stop_reason, entree: res.usage?.input_tokens, sortie: res.usage?.output_tokens }));
    if (res.stop_reason === "refusal" || !text.trim()) return null;
    return { text, truncated: res.stop_reason === "max_tokens" };
  } catch (e) {
    // crédits épuisés, saturation, panne : on note la raison (jamais la clé) et Gemini prend le relais
    const err = e as { status?: number; message?: string };
    console.log(JSON.stringify({ model, erreur: err?.status, message: String(err?.message || e).slice(0, 160) }));
    return null;
  }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "POST attendu" }, 405);
  const g = await garde(req, "ia", PLAFOND_JOUR);
  if (g === "origine") return json({ error: "non autorisé" }, 403);
  if (g === "quota") return json({ error: "trop de demandes aujourd'hui", status: 429 }, 429);
  try {
    const { prompt, images = [], web = false, rapide = false, qualite = false } = await req.json();
    if (typeof prompt !== "string" || !prompt || prompt.length > 80000 || !Array.isArray(images) || images.length > 6) {
      return json({ error: "requête invalide" }, 400);
    }
    if (web !== true) {
      // Modèle soigné (Opus, plus cher) : plafond à part par adresse IP ; au-delà, Haiku répond
      const soigne = qualite === true && rapide !== true && (await garde(req, "ia-qualite", QUALITE_JOUR, true)) === null;
      const t = await claude(prompt, images, rapide === true, soigne);
      if (t) return json(t.truncated ? { text: t.text, truncated: true } : { text: t.text });
    }
    const gkey = Deno.env.get("GEMINI_API_KEY") || Deno.env.get("GEMINI_API_kEY");
    if (!gkey) return json({ error: "clé GEMINI_API_KEY absente", status: 503 }, 503);
    return json({ text: await gemini(gkey, prompt, images, web, rapide === true) });
  } catch (e) {
    return json({ error: String((e as Error)?.message || e) }, 500);
  }
});
