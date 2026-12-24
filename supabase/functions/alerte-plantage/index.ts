// Fonction « alerte-plantage » (projet Supabase partagé « Jobello »).
// Toutes les 10 minutes (pg_cron, en-tête x-cron = push_config.cron_secret), elle demande à PostHog
// si Mijonote, Cozy Spots ou Jobolino ont planté chez quelqu'un (événements « plantage » et « $exception »
// envoyés par mesure.js). Si oui : notification sur le téléphone de Tullio (QG Business), au plus une par appli et par heure.
// Secret utilisé : POSTHOG_PERSONAL_KEY (déjà posé pour la fonction « suivi »).
import { createClient } from "npm:@supabase/supabase-js@2";

const OWNER = Deno.env.get("QG_OWNER") || "36cd7f8d-6cb5-4dcc-8a44-b915f98212f2";
const PH_HOST = Deno.env.get("POSTHOG_HOST") || "https://eu.posthog.com";
const PH_PROJET = Deno.env.get("POSTHOG_PROJECT") || "391128";
const NOMS: Record<string, string> = { mijonote: "Mijonote", goodfood: "Cozy Spots", jobolino: "Jobolino" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "content-type": "application/json" } });

function cleServeur(): string {
  try {
    const k = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") || "{}");
    const v = Object.values(k)[0];
    if (typeof v === "string" && v) return v;
  } catch (_) { /* ancien format */ }
  return Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
}

async function hogql(cle: string, q: string): Promise<unknown[][]> {
  const r = await fetch(`${PH_HOST}/api/projects/${PH_PROJET}/query/`, {
    method: "POST",
    headers: { authorization: `Bearer ${cle}`, "content-type": "application/json" },
    body: JSON.stringify({ query: { kind: "HogQLQuery", query: q } }),
  });
  if (!r.ok) throw new Error(`PostHog ${r.status} ${(await r.text()).slice(0, 200)}`);
  return (await r.json()).results || [];
}

Deno.serve(async (req) => {
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, cleServeur(), { auth: { persistSession: false } });
  const { data: conf } = await sb.from("push_config").select("cron_secret").eq("id", 1).single();
  const recu = req.headers.get("x-cron") || "";
  if (!conf?.cron_secret || recu !== conf.cron_secret) return json({ erreur: "refusé" }, 401);

  const cle = Deno.env.get("POSTHOG_PERSONAL_KEY");
  if (!cle) return json({ erreur: "POSTHOG_PERSONAL_KEY manquant" }, 500);
  const lignes = await hogql(cle, `
    select properties.app as app, count() as n, uniq(distinct_id) as gens,
           any(coalesce(properties.message, properties.$exception_message, toString(properties.$exception_values))) as msg
    from events
    where event in ('plantage', '$exception') and timestamp > now() - interval 10 minute
    group by app order by n desc`);

  const envoyees: string[] = [];
  for (const [app, n, gens, msg] of lignes as [string, number, number, string][]) {
    const nom = NOMS[String(app)] || String(app || "une appli");
    const depuis = new Date(Date.now() - 3600_000).toISOString();
    const { count } = await sb.from("push_queue").select("key", { count: "exact", head: true })
      .eq("app", "qg").eq("kind", "plantage").like("key", `plantage-${app}-%`).gte("created_at", depuis);
    if (count) continue;
    // $exception_values arrive comme ["message"] : on enlève crochets et guillemets pour une phrase lisible.
    const texte = String(msg || "").replace(/^\s*\[\s*"?|"?\s*\]\s*$/g, "").replace(/\\"/g, '"').replace(/\s+/g, " ").trim().slice(0, 140);
    await sb.from("push_queue").insert({
      user_id: OWNER, app: "qg", kind: "plantage", key: `plantage-${app}-${Date.now()}`, send_at: new Date().toISOString(),
      title: `⚠️ ${nom} a planté`,
      body: `${n} erreur(s) en 10 min chez ${gens} personne(s).${texte ? " " + texte : ""} Demande à Claude de regarder.`,
      url: `${PH_HOST}/project/${PH_PROJET}/error_tracking`,
    });
    envoyees.push(nom);
  }
  return json({ ok: true, erreurs: lignes.length, alertes: envoyees });
});
