// Fonction « suivi » (projet Supabase partagé « Jobello ») : écran « Mes applis en direct » de QG Business.
// Réservée au compte de Tullio. Les clés restent ici (secrets Supabase), jamais sur le téléphone :
//   POSTHOG_PERSONAL_KEY  clé personnelle PostHog (lecture « query:read », projet Applis 391128, région EU)
//   STRIPE_SECRET_KEY     clé Stripe restreinte en lecture (facultative tant que Stripe n'est pas branché)
// Les stores sont lus sur les pages publiques (rien à coller). Les coûts IA sont estimés à partir du compteur fn_quota (journée d'hier).

const OWNER = Deno.env.get("QG_OWNER") || "36cd7f8d-6cb5-4dcc-8a44-b915f98212f2";
const PH_HOST = Deno.env.get("POSTHOG_HOST") || "https://eu.posthog.com";
const PH_PROJET = Deno.env.get("POSTHOG_PROJECT") || "391128";
const ORIGINES = [/^https:\/\/tulliodisegni-art\.github\.io$/, /^http:\/\/localhost(:\d+)?$/, /^http:\/\/127\.0\.0\.1(:\d+)?$/];

type Appli = { id: string; nom: string; bundle: string; cle: RegExp; etapes: [string, string][]; stat: [string, string] };
const APPLIS: Appli[] = [
  { id: "mijonote", nom: "Mijonote", bundle: "fr.officinadisegni.mijonote", cle: /mijo/i,
    etapes: [["compte_cree", "compte"], ["recette_ajoutee", "1re recette"], ["lecture_lancee", "lecture IA"], ["livre_pdf_cree", "livre PDF"]],
    stat: ["recette_ajoutee", "recettes ajoutées (7 j)"] },
  { id: "cozy", nom: "Cozy Spots", bundle: "fr.officinadisegni.goodfood", cle: /good|cozy|cosy|gf/i,
    etapes: [["compte_cree", "compte"], ["adresse_ajoutee", "1re adresse"], ["ami_suivi", "ami suivi"], ["adresse_partagee", "partage"]],
    stat: ["adresse_ajoutee", "adresses ajoutées (7 j)"] },
  { id: "jobolino", nom: "Jobolino", bundle: "fr.officinadisegni.jobolino", cle: /job/i,
    etapes: [["compte_cree", "compte"], ["cv_importe", "CV importé"], ["candidature_ajoutee", "candidature"], ["cv_adapte", "CV adapté"]],
    stat: ["candidature_ajoutee", "candidatures (7 j)"] },
];
const NOMS_EVT: Record<string, string> = {
  compte_cree: "nouveau compte", connexion: "connexion", recette_ajoutee: "recette ajoutée", lecture_lancee: "lecture IA",
  idee_demandee: "idée de recette demandée", livre_pdf_cree: "livre PDF créé", adresse_ajoutee: "adresse ajoutée",
  adresse_testee: "adresse testée", envie_ajoutee: "envie ajoutée", ami_suivi: "ami suivi", adresse_partagee: "adresse partagée",
  cv_importe: "CV importé", candidature_ajoutee: "candidature ajoutée", statut_change: "candidature mise à jour", cv_adapte: "CV adapté",
  invitation_validee: "invitation validée", appli_installee: "appli installée",
};
// Coût moyen estimé d'un appel (en €), d'après les modèles de la fonction ia (Flash-Lite / Haiku, Opus pour la qualité).
const PRIX_APPEL: Record<string, number> = { ia: 0.002, "ia-qualite": 0.06, image: 0.04 };
// Abonnements fixes ramenés au mois (€).
const FIXES: [string, number][] = [["Apple Developer", 99 / 12], ["Domaines OVH", 48.54 / 12]];

const quelleAppli = (v: unknown) => APPLIS.find((a) => a.cle.test(String(v || "")));
const json = (b: unknown, s = 200, o = "") =>
  new Response(JSON.stringify(b), { status: s, headers: { "content-type": "application/json", ...cors(o) } });
function cors(o: string): Record<string, string> {
  return {
    "access-control-allow-origin": ORIGINES.some((r) => r.test(o)) ? o : "https://tulliodisegni-art.github.io",
    "access-control-allow-headers": "authorization, apikey, content-type",
    "access-control-allow-methods": "POST, OPTIONS",
    vary: "origin",
  };
}

async function estTullio(req: Request): Promise<boolean> {
  const t = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  if (!t) return false;
  const url = Deno.env.get("SUPABASE_URL")!;
  const key = Deno.env.get("SUPABASE_ANON_KEY") || Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const r = await fetch(`${url}/auth/v1/user`, { headers: { apikey: key, authorization: `Bearer ${t}` } });
  if (!r.ok) return false;
  const u = await r.json().catch(() => ({}));
  return u && u.id === OWNER;
}

async function hogql(cle: string, q: string): Promise<unknown[][]> {
  const r = await fetch(`${PH_HOST}/api/projects/${PH_PROJET}/query/`, {
    method: "POST",
    headers: { authorization: `Bearer ${cle}`, "content-type": "application/json" },
    body: JSON.stringify({ query: { kind: "HogQLQuery", query: q } }),
  });
  if (!r.ok) {
    const t = (await r.text()).slice(0, 300);
    console.log(JSON.stringify({ posthog: r.status, detail: t }));
    throw new Error(`PostHog ${r.status} ${t.slice(0, 120)}`);
  }
  const j = await r.json();
  return j.results || [];
}

async function lirePosthog() {
  const cle = Deno.env.get("POSTHOG_PERSONAL_KEY");
  if (!cle) return { manque: true };
  const [parEvt, fil] = await Promise.all([
    // Par appli et par événement sur 7 jours : personnes distinctes, dont aujourd'hui (heure de Paris).
    hogql(cle, `select properties.app as app, event,
        uniq(person_id) as p7, uniqIf(person_id, toDate(toTimeZone(timestamp, 'Europe/Paris')) = toDate(toTimeZone(now(), 'Europe/Paris'))) as pj, count() as n7
      from events where timestamp > now() - interval 7 day
      group by app, event limit 2000`),
    hogql(cle, `select timestamp, properties.app, event from events
      where timestamp > now() - interval 3 day and event in (${Object.keys(NOMS_EVT).filter((e) => e !== "connexion").map((e) => `'${e}'`).join(",")})
      order by timestamp desc limit 30`),
  ]);
  const par: Record<string, Record<string, { p7: number; pj: number; n7: number }>> = {};
  for (const [app, evt, p7, pj, n7] of parEvt) {
    const a = quelleAppli(app);
    if (!a) continue;
    const e = ((par[a.id] ||= {})[String(evt)] ||= { p7: 0, pj: 0, n7: 0 });
    e.p7 += Number(p7) || 0; e.pj += Number(pj) || 0; e.n7 += Number(n7) || 0;
  }
  const applis: Record<string, unknown> = {};
  for (const a of APPLIS) {
    const m = par[a.id] || {};
    const visites = (fn: (x: { p7: number; pj: number }) => number) => {
      // Visites = personnes distinctes ayant vu une page (sans cookie, une visite ≈ une personne).
      const pv = m["$pageview"];
      if (pv) return fn(pv);
      return Math.max(0, ...Object.values(m).map(fn));
    };
    applis[a.id] = {
      visites_jour: visites((x) => x.pj),
      visites_7j: visites((x) => x.p7),
      comptes_7j: (m["compte_cree"] || { n7: 0 }).n7,
      installs_7j: (m["appli_installee"] || { n7: 0 }).n7,
      stat: { label: a.stat[1], n: (m[a.stat[0]] || { n7: 0 }).n7 },
      etapes: [["visite", visites((x) => x.p7)] as [string, number]].concat(a.etapes.map(([e, l]) => [l, (m[e] || { p7: 0 }).p7])),
    };
  }
  const evenements = fil.map(([ts, app, evt]) => {
    const a = quelleAppli(app);
    return { ts: String(ts), appli: a ? a.nom : String(app || "?"), texte: NOMS_EVT[String(evt)] || String(evt) };
  });
  return { applis, evenements };
}

async function stripe(path: string, cle: string) {
  const r = await fetch(`https://api.stripe.com/v1/${path}`, { headers: { authorization: `Bearer ${cle}` } });
  if (!r.ok) throw new Error(`Stripe ${r.status}`);
  return r.json();
}
async function lireStripe(debutMois: number) {
  const cle = Deno.env.get("STRIPE_SECRET_KEY");
  if (!cle) return { manque: true };
  const [subs, charges] = await Promise.all([
    stripe("subscriptions?status=active&limit=100&expand[]=data.items.data.price.product", cle),
    stripe(`charges?limit=100&created[gte]=${debutMois}`, cle),
  ]);
  const abonnes: Record<string, number> = {}, mrr: Record<string, number> = {};
  for (const s of subs.data || []) {
    const it = s.items?.data?.[0];
    const id = appliDeStripe(it?.price?.product);
    abonnes[id] = (abonnes[id] || 0) + 1;
    mrr[id] = (mrr[id] || 0) + mensuel(it?.price) * (it?.quantity || 1);
  }
  let revenus = 0;
  const evenements: { ts: string; appli: string; texte: string }[] = [];
  for (const c of charges.data || []) {
    if (c.status !== "succeeded") continue;
    const net = (c.amount - (c.amount_refunded || 0)) / 100;
    revenus += net;
    evenements.push({ ts: new Date(c.created * 1000).toISOString(), appli: "Stripe", texte: `paiement reçu ${net.toFixed(2).replace(".", ",")} €${c.description ? " · " + c.description : ""}` });
  }
  return { abonnes, mrr, revenus, evenements };
}

// Stores : pages publiques. « en ligne » dès que l'appli est publiée, sinon « pas encore ».
async function lireStores() {
  const out: Record<string, { apple: boolean | null; google: boolean | null }> = {};
  await Promise.all(APPLIS.map(async (a) => {
    const s = { apple: null as boolean | null, google: null as boolean | null };
    try {
      const r = await fetch(`https://itunes.apple.com/lookup?bundleId=${a.bundle}&country=fr`);
      if (r.ok) s.apple = ((await r.json()).resultCount || 0) > 0;
    } catch { /* inconnu */ }
    try {
      const r = await fetch(`https://play.google.com/store/apps/details?id=${a.bundle}&hl=fr`, { redirect: "manual" });
      s.google = r.status === 200 ? true : r.status === 404 ? false : null;
      await r.body?.cancel();
    } catch { /* inconnu */ }
    out[a.id] = s;
  }));
  return out;
}

// fn_quota (compteur anti-abus de la fonction ia) ne garde que 2 jours : on prend la journée d'hier
// et on l'étend au mois en cours (estimation, affichée « ≈ »).
async function lireCoutsIA() {
  const url = Deno.env.get("SUPABASE_URL")!;
  const sr = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const jHier = new Date(Date.now() - 864e5).toISOString().slice(0, 10);
  const r = await fetch(`${url}/rest/v1/fn_quota?select=fn,n&jour=eq.${jHier}`, {
    headers: { apikey: sr, ...(sr.startsWith("eyJ") ? { authorization: `Bearer ${sr}` } : {}) },
  });
  const rows: { fn: string; n: number }[] = r.ok ? await r.json() : [];
  let hier = 0, appels = 0;
  for (const x of rows) {
    const k = (Number(x.n) || 0) + 1; // n part de 0 au 1er appel
    hier += k * (PRIX_APPEL[x.fn] ?? 0.002); appels += k;
  }
  const jours = new Date().getUTCDate();
  return { mois: hier * jours, hier, appels };
}

// ---------- Fiche détaillée d'une appli : 30 derniers jours, jour par jour (heure de Paris) ----------
const jourParis = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris" }).format(d); // AAAA-MM-JJ
function jours30(): string[] {
  const out: string[] = [];
  for (let i = 29; i >= 0; i--) out.push(jourParis(new Date(Date.now() - i * 864e5)));
  return [...new Set(out)];
}
const appliDeStripe = (p: { name?: string; metadata?: Record<string, string> } | string | null | undefined) => {
  const o = typeof p === "object" && p ? p : {};
  const nom = `${o.name || ""} ${o.metadata?.app || ""}`;
  return /coach|job/i.test(nom) ? "jobolino" : (quelleAppli(nom)?.id || "autre");
};
const mensuel = (price: { unit_amount?: number; recurring?: { interval?: string; interval_count?: number } } | undefined) => {
  if (!price || !price.recurring) return 0;
  const eur = (price.unit_amount || 0) / 100, n = price.recurring.interval_count || 1;
  const parMois: Record<string, number> = { day: 30.44, week: 4.345, month: 1, year: 1 / 12 };
  return eur * (parMois[price.recurring.interval || "month"] ?? 1) / n;
};

async function detailPosthog(a: Appli) {
  const cle = Deno.env.get("POSTHOG_PERSONAL_KEY");
  if (!cle) return { manque: true };
  const rows = await hogql(cle, `select toString(toDate(toTimeZone(timestamp, 'Europe/Paris'))) as j, properties.app as app, event,
      properties.plateforme as pf, uniq(person_id) as p, count() as n
    from events where timestamp > now() - interval 31 day and event in ('$pageview', 'appli_installee', 'compte_cree')
    group by j, app, event, pf limit 5000`);
  const parJour: Record<string, { visites: number; installs: number; ios: number; android: number; comptes: number }> = {};
  for (const [j, app, evt, pf, p, n] of rows) {
    if (quelleAppli(app)?.id !== a.id) continue;
    const d = (parJour[String(j)] ||= { visites: 0, installs: 0, ios: 0, android: 0, comptes: 0 });
    if (evt === "$pageview") d.visites += Number(p) || 0;
    else if (evt === "compte_cree") d.comptes += Number(n) || 0;
    else if (evt === "appli_installee") { d.installs += Number(n) || 0; if (pf === "ios") d.ios += Number(n) || 0; else if (pf === "android") d.android += Number(n) || 0; }
  }
  return { parJour };
}

async function detailStripe(a: Appli) {
  const cle = Deno.env.get("STRIPE_SECRET_KEY");
  if (!cle) return { manque: true };
  const depuis = Math.floor((Date.now() - 31 * 864e5) / 1000);
  const [actifs, recents, annules, factures] = await Promise.all([
    stripe("subscriptions?status=active&limit=100&expand[]=data.items.data.price.product", cle),
    stripe(`subscriptions?status=all&limit=100&created[gte]=${depuis}&expand[]=data.items.data.price.product`, cle),
    stripe("subscriptions?status=canceled&limit=100&expand[]=data.items.data.price.product", cle),
    stripe(`invoices?status=paid&limit=100&created[gte]=${depuis}&expand[]=data.lines.data.price.product`, cle),
  ]);
  // deno-lint-ignore no-explicit-any
  const prod = (s: any) => s.items?.data?.[0]?.price?.product;
  // deno-lint-ignore no-explicit-any
  const aMoi = (s: any) => appliDeStripe(prod(s)) === a.id;
  let mrr = 0, abonnes = 0;
  for (const s of (actifs.data || []).filter(aMoi)) { abonnes++; mrr += mensuel(s.items?.data?.[0]?.price) * (s.items?.data?.[0]?.quantity || 1); }
  const parJour: Record<string, { revenus: number; nouveaux: number; partis: number }> = {};
  const jour = (t: number) => (parJour[jourParis(new Date(t * 1000))] ||= { revenus: 0, nouveaux: 0, partis: 0 });
  for (const s of (recents.data || []).filter(aMoi)) jour(s.created).nouveaux++;
  for (const s of (annules.data || []).filter(aMoi)) if (s.canceled_at && s.canceled_at >= depuis) jour(s.canceled_at).partis++;
  for (const f of factures.data || []) {
    // deno-lint-ignore no-explicit-any
    const lignes = (f.lines?.data || []).filter((l: any) => appliDeStripe(l.price?.product) === a.id);
    // deno-lint-ignore no-explicit-any
    const eur = lignes.reduce((t: number, l: any) => t + (l.amount || 0), 0) / 100;
    if (eur) jour(f.status_transitions?.paid_at || f.created).revenus += eur;
  }
  return { mrr, abonnes, parJour };
}

async function detail(a: Appli, o: string) {
  const garde = async <T>(p: Promise<T>) => { try { return await p; } catch (e) { return { erreur: String((e as Error).message || e) }; } };
  const [ph, st] = await Promise.all([garde(detailPosthog(a)), garde(detailStripe(a))]);
  // deno-lint-ignore no-explicit-any
  const P = ph as any, S = st as any;
  const serie = jours30().map((j) => ({
    j,
    ...(P.parJour?.[j] || { visites: 0, installs: 0, ios: 0, android: 0, comptes: 0 }),
    ...(S.parJour?.[j] || { revenus: 0, nouveaux: 0, partis: 0 }),
  }));
  return json({
    maj: new Date().toISOString(), id: a.id, nom: a.nom, serie,
    mrr: S.manque || S.erreur ? null : S.mrr, abonnes: S.manque || S.erreur ? null : S.abonnes,
    sources: {
      posthog: P.manque ? "à brancher" : P.erreur ? "erreur : " + P.erreur : "ok",
      stripe: S.manque ? "à brancher" : S.erreur ? "erreur : " + S.erreur : "ok",
    },
  }, 200, o);
}

Deno.serve(async (req) => {
  const o = req.headers.get("origin") || "";
  if (req.method === "OPTIONS") return new Response(null, { headers: cors(o) });
  if (o && !ORIGINES.some((r) => r.test(o))) return json({ erreur: "origine" }, 403, o);
  if (!(await estTullio(req))) return json({ erreur: "réservé à Tullio" }, 401, o);
  const corps = await req.json().catch(() => ({}));
  const choix = APPLIS.find((x) => x.id === corps?.appli);
  if (choix) return detail(choix, o);

  const now = new Date();
  const debut = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const garde = async <T>(p: Promise<T>) => { try { return await p; } catch (e) { return { erreur: String((e as Error).message || e) }; } };
  const [ph, st, stores, ia] = await Promise.all([
    garde(lirePosthog()), garde(lireStripe(Math.floor(debut.getTime() / 1000))), garde(lireStores()), garde(lireCoutsIA()),
  ]);
  const fixes = FIXES.reduce((s, [, v]) => s + v, 0);
  // deno-lint-ignore no-explicit-any
  const P = ph as any, S = st as any, I = ia as any;
  const evenements = [...(P.evenements || []), ...(S.evenements || [])].sort((a, b) => (a.ts < b.ts ? 1 : -1)).slice(0, 25);
  if (I.hier > 0) evenements.push({ ts: new Date(Date.now() - 864e5).toISOString().slice(0, 10) + "T23:59:00Z", appli: "IA", texte: `coût IA d'hier ≈ ${I.hier.toFixed(2).replace(".", ",")} €` });
  evenements.sort((a, b) => (a.ts < b.ts ? 1 : -1));

  return json({
    maj: now.toISOString(),
    applis: APPLIS.map((a) => ({
      id: a.id, nom: a.nom,
      ...((P.applis || {})[a.id] || {}),
      abonnes: S.manque || S.erreur ? null : (S.abonnes?.[a.id] || 0),
      mrr: S.manque || S.erreur ? null : (S.mrr?.[a.id] || 0),
      stores: (stores as Record<string, unknown>)[a.id] || null,
    })),
    argent: {
      revenus: S.manque || S.erreur ? null : S.revenus,
      couts: fixes + (I.mois || 0),
      detail_couts: [...FIXES.map(([n, v]) => ({ nom: n, eur: v })), { nom: `IA ≈ (${I.appels || 0} appels hier × ${now.getUTCDate()} j)`, eur: I.mois || 0 }],
    },
    evenements: evenements.slice(0, 25),
    sources: {
      posthog: P.manque ? "à brancher" : P.erreur ? "erreur : " + P.erreur : "ok",
      stripe: S.manque ? "à brancher" : S.erreur ? "erreur : " + S.erreur : "ok",
    },
  }, 200, o);
});
