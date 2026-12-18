// Fonction « sauvegarde » (déployée à l'identique dans les projets Supabase « Jobello » et « Good Food »).
// Utilisée UNIQUEMENT par la sauvegarde nocturne de GitHub Actions (QG-Business, .github/workflows/sauvegarde.yml).
// Aucun mot de passe dans GitHub : GitHub prouve son identité avec un jeton OIDC signé
// (dépôt tulliodisegni-art/QG-Business, fichier sauvegarde.yml, branche main, lancement planifié ou manuel).
//   { action: "mdp" }                       -> mot de passe du rôle lecture seule « sauvegarde » (gardé dans Vault).
//   { action: "fichiers", bucket, chemins } -> liens de téléchargement (1 h) pour copier les fichiers du Storage.
import { createRemoteJWKSet, jwtVerify } from "npm:jose@5";
import postgres from "npm:postgres@3";
import { createClient } from "npm:@supabase/supabase-js@2";

const DEPOT = "tulliodisegni-art/QG-Business";
const FICHIER = `${DEPOT}/.github/workflows/sauvegarde.yml@refs/heads/main`;
const JWKS = createRemoteJWKSet(new URL("https://token.actions.githubusercontent.com/.well-known/jwks"));
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "content-type": "application/json" } });

function cleServeur(): string {
  try {
    const k = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") || "{}");
    const v = Object.values(k)[0];
    if (typeof v === "string" && v) return v;
  } catch (_) { /* ancien format */ }
  return Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
}

async function githubOk(req: Request): Promise<boolean> {
  const jeton = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  if (!jeton) return false;
  try {
    const { payload: p } = await jwtVerify(jeton, JWKS, {
      issuer: "https://token.actions.githubusercontent.com",
      audience: "supabase-sauvegarde",
    });
    return p.repository === DEPOT && p.repository_owner === "tulliodisegni-art" &&
      String(p.job_workflow_ref || p.workflow_ref || "").toLowerCase() === FICHIER.toLowerCase() &&
      p.ref === "refs/heads/main" && ["schedule", "workflow_dispatch"].includes(String(p.event_name));
  } catch (_) {
    return false;
  }
}

// Empreinte SCRAM-SHA-256 : le mot de passe en clair n'arrive jamais dans la base ni dans ses journaux.
async function scram(mdp: string): Promise<string> {
  const sel = crypto.getRandomValues(new Uint8Array(16));
  const cle = await crypto.subtle.importKey("raw", new TextEncoder().encode(mdp), "PBKDF2", false, ["deriveBits"]);
  const sale = new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: sel, iterations: 4096 }, cle, 256));
  const hk = await crypto.subtle.importKey("raw", sale, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const ck = new Uint8Array(await crypto.subtle.sign("HMAC", hk, new TextEncoder().encode("Client Key")));
  const sk = new Uint8Array(await crypto.subtle.sign("HMAC", hk, new TextEncoder().encode("Server Key")));
  const stocke = new Uint8Array(await crypto.subtle.digest("SHA-256", ck));
  const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u));
  return `SCRAM-SHA-256$4096:${b64(sel)}$${b64(stocke)}:${b64(sk)}`;
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ erreur: "méthode" }, 405);
  if (!(await githubOk(req))) return json({ erreur: "refusé" }, 401);
  const corps = await req.json().catch(() => ({}));

  if (corps.action === "mdp") {
    // Mot de passe gardé dans le coffre chiffré de Supabase (Vault). Créé au premier appel, puis toujours le même
    // (le pooler Supabase garde l'ancien en mémoire : le changer chaque nuit casserait la connexion).
    const sql = postgres(Deno.env.get("SUPABASE_DB_URL")!, { max: 1, prepare: false });
    try {
      const [l] = await sql`select decrypted_secret from vault.decrypted_secrets where name = 'sauvegarde_mdp'`;
      if (l?.decrypted_secret) return json({ mdp: l.decrypted_secret });
      const octets = crypto.getRandomValues(new Uint8Array(32));
      const mdp = btoa(String.fromCharCode(...octets)).replace(/[^A-Za-z0-9]/g, "x");
      await sql.unsafe(`alter role sauvegarde with password '${await scram(mdp)}'`);
      await sql`select vault.create_secret(${mdp}, 'sauvegarde_mdp', 'Mot de passe du rôle lecture seule sauvegarde (GitHub Actions QG-Business)')`;
      return json({ mdp });
    } finally {
      await sql.end();
    }
  }

  if (corps.action === "fichiers") {
    const { bucket, chemins } = corps;
    if (typeof bucket !== "string" || !Array.isArray(chemins) || chemins.length > 500) return json({ erreur: "demande invalide" }, 400);
    const sb = createClient(Deno.env.get("SUPABASE_URL")!, cleServeur(), { auth: { persistSession: false } });
    const { data, error } = await sb.storage.from(bucket).createSignedUrls(chemins, 3600);
    if (error) return json({ erreur: error.message }, 500);
    return json({ liens: (data || []).map((d) => ({ chemin: d.path, url: d.signedUrl, erreur: d.error })) });
  }

  return json({ erreur: "action inconnue" }, 400);
});
