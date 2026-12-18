# Sauvegardes des bases (Mijonote, Repz, QG, site Jobolino, Cozy Spots)

## Ce qui tourne
- Chaque nuit vers 2 h 30 (heure de Paris), l'action GitHub **« Sauvegarde des bases »** copie :
  - la base Supabase **Jobello** (Mijonote, Repz, QG Business, site Jobolino) **et ses fichiers** (photos, CV, PDF) ;
  - la base Supabase **Good Food** (Cozy Spots).
- Juste après la copie, elle **restaure la base dans une base vide** et recompte chaque table. Si une table manque
  ou n'a pas le bon nombre de lignes, l'action échoue et **GitHub envoie un mail**.
- La copie est **chiffrée** puis gardée **90 jours** (onglet Actions du dépôt QG-Business > une exécution > « Artifacts »).
- La base **Jobolino** (appli des stores) est sur l'offre payante : Supabase la sauvegarde déjà chaque jour (7 jours).

## Sécurité
- Aucun mot de passe n'est rangé dans GitHub. La fonction Supabase `sauvegarde` vérifie que c'est bien ce fichier,
  sur la branche main de QG-Business, qui l'appelle (jeton signé par GitHub), puis donne le mot de passe (gardé dans le coffre chiffré Vault de Supabase)
  au rôle `sauvegarde` (lecture seule).
- Les copies sont chiffrées avec la clé publique `age15hz8e8rmcuafgxxsrgdn6dslughlj25vymky380hzu2ch50vjs8sjzaxfy`.
  La **clé privée** (seule capable de les ouvrir) est dans les fichiers du projet Claude « Marketing » :
  `sauvegardes/CLE-PRIVEE-sauvegardes-NE-PAS-PARTAGER.txt`. Ne jamais la mettre dans un dépôt GitHub (ils sont publics).

## Restaurer (à demander à Claude, il sait faire)
1. Télécharger l'artifact voulu (ex. `sauvegarde-jobello-…`) et le dézipper : on obtient `jobello.tar.age`.
2. Déchiffrer : `age -d -i CLE-PRIVEE-sauvegardes-NE-PAS-PARTAGER.txt jobello.tar.age | tar -xf -`
   → `base.dump` (base complète), `source.txt` (lignes par table), `fichiers/` (fichiers par bucket).
3. Remettre une table ou toute la base (chaîne de connexion « Session pooler » du tableau de bord Supabase) :
   `pg_restore --no-owner --no-privileges --data-only -t nom_table -d "<connexion>" base.dump`
   (ou sans `-t` pour tout reprendre, de préférence dans un projet neuf).
4. Remettre des fichiers : les renvoyer dans le bucket du même nom (Storage > bucket > Upload).
