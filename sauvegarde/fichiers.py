"""Télécharge tous les fichiers Supabase Storage listés (bucket<TAB>chemin) via la fonction Supabase « sauvegarde »."""
import json, os, sys, urllib.request, urllib.parse, concurrent.futures as cf

liste, dossier, fonction = sys.argv[1], sys.argv[2], sys.argv[3]

def jeton():
    """Jeton OIDC GitHub tout neuf (ils expirent vite)."""
    url = os.environ["ACTIONS_ID_TOKEN_REQUEST_URL"] + "&audience=supabase-sauvegarde"
    req = urllib.request.Request(url, headers={"Authorization": "bearer " + os.environ["ACTIONS_ID_TOKEN_REQUEST_TOKEN"]})
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.load(r)["value"]
par_bucket = {}
for ligne in open(liste, encoding="utf-8"):
    ligne = ligne.rstrip("\n")
    if "\t" in ligne:
        b, n = ligne.split("\t", 1)
        par_bucket.setdefault(b, []).append(n)

def liens(bucket, chemins):
    req = urllib.request.Request(fonction, data=json.dumps({"action": "fichiers", "bucket": bucket, "chemins": chemins}).encode(),
                                 headers={"Authorization": "Bearer " + jeton(), "content-type": "application/json"})
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.load(r)["liens"]

def telecharger(bucket, l):
    if not l.get("url"):
        return f"{bucket}/{l['chemin']} : {l.get('erreur')}"
    cible = os.path.join(dossier, bucket, l["chemin"])
    os.makedirs(os.path.dirname(cible), exist_ok=True)
    url = l["url"] if l["url"].startswith("http") else fonction.split("/functions/")[0] + "/storage/v1" + l["url"]
    for essai in range(3):
        try:
            urllib.request.urlretrieve(url, cible)
            return None
        except Exception as e:
            err = e
    return f"{bucket}/{l['chemin']} : {err}"

erreurs, total = [], 0
for bucket, chemins in par_bucket.items():
    for i in range(0, len(chemins), 200):
        lot = liens(bucket, chemins[i:i + 200])
        total += len(lot)
        with cf.ThreadPoolExecutor(8) as ex:
            erreurs += [e for e in ex.map(lambda l: telecharger(bucket, l), lot) if e]
print(f"{total - len(erreurs)} / {total} fichiers copiés")
for e in erreurs[:20]:
    print("::warning::" + e)
# Échec si plus de 2 % des fichiers manquent
if total and len(erreurs) > max(2, total // 50):
    sys.exit(1)
