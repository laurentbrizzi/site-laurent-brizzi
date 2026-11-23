#!/usr/bin/env node
/* ==========================================================================
   qr.mjs — fabriquer un QR code en SVG et en PNG, sans aucune dépendance.

   POURQUOI CE SCRIPT EXISTE

   La notice du kit est atteinte par un QR code imprimé sur l'emballage et
   gravé au laser sous le socle (CLAUDE.md §10). Un QR code gravé dans cent
   boîtes ne se corrige pas : il doit être juste du premier coup, et il doit
   pouvoir être refait à l'identique pour les notices suivantes.

   Le projet n'a aucune dépendance, et une bibliothèque de QR code aurait été
   la première. Le format est public et stable (ISO/IEC 18004) : quelques
   centaines de lignes suffisent, et Node fournit déjà la compression du PNG.

   USAGE

     node scripts/qr.mjs <adresse> <dossier-de-sortie> [--niveau Q] [--module 20]

     node scripts/qr.mjs https://laurentbrizzi.fr/notice/basilique-kit/ notice/basilique-kit

   Produit qr-code.svg (gravure laser, impression vectorielle) et
   qr-code.png (impression, aperçu), et affiche la version retenue.

   --niveau   L, M, Q ou H : la part du code qui peut être abîmée sans qu'il
              cesse de se lire — 7, 15, 25 ou 30 %. Q par défaut : un carton
              se raye, un socle se frotte, et Q garde le code compact.
   --module   taille d'un module en pixels pour le PNG (20 par défaut).

   AVANT D'IMPRIMER OU DE GRAVER : scanner le fichier avec un téléphone, et
   vérifier qu'il ouvre bien la bonne page. Rien ne remplace ce geste.
   ========================================================================== */

import { writeFileSync, mkdirSync } from "node:fs";
import { deflateSync } from "node:zlib";
import { join } from "node:path";


/* --------------------------------------------------------------------------
   Les tables du format

   Pour chaque version (1 à 10) et chaque niveau de correction : le nombre de
   mots de correction par bloc, puis les groupes de blocs [nombre, mots de
   données par bloc]. Recopiées de la norme ; une seule erreur ici fausse
   tout le code, d'où la vérification croisée décrite dans CLAUDE.md.
   -------------------------------------------------------------------------- */

const BLOCS = {
  1:  { L: [7,  [[1, 19]]],          M: [10, [[1, 16]]],          Q: [13, [[1, 13]]],          H: [17, [[1, 9]]] },
  2:  { L: [10, [[1, 34]]],          M: [16, [[1, 28]]],          Q: [22, [[1, 22]]],          H: [28, [[1, 16]]] },
  3:  { L: [15, [[1, 55]]],          M: [26, [[1, 44]]],          Q: [18, [[2, 17]]],          H: [22, [[2, 13]]] },
  4:  { L: [20, [[1, 80]]],          M: [18, [[2, 32]]],          Q: [26, [[2, 24]]],          H: [16, [[4, 9]]] },
  5:  { L: [26, [[1, 108]]],         M: [24, [[2, 43]]],          Q: [18, [[2, 15], [2, 16]]], H: [22, [[2, 11], [2, 12]]] },
  6:  { L: [18, [[2, 68]]],          M: [16, [[4, 27]]],          Q: [24, [[4, 19]]],          H: [28, [[4, 15]]] },
  7:  { L: [20, [[2, 78]]],          M: [18, [[4, 31]]],          Q: [18, [[2, 14], [4, 15]]], H: [26, [[4, 13], [1, 14]]] },
  8:  { L: [24, [[2, 97]]],          M: [22, [[2, 38], [2, 39]]], Q: [22, [[4, 18], [2, 19]]], H: [26, [[4, 14], [2, 15]]] },
  9:  { L: [30, [[2, 116]]],         M: [22, [[3, 36], [2, 37]]], Q: [20, [[4, 16], [4, 17]]], H: [24, [[4, 12], [4, 13]]] },
  10: { L: [18, [[2, 68], [2, 69]]], M: [26, [[4, 43], [1, 44]]], Q: [24, [[6, 19], [2, 20]]], H: [28, [[6, 15], [2, 16]]] },
};

/* Centres des motifs d'alignement, par version. */
const ALIGNEMENTS = {
  1: [], 2: [6, 18], 3: [6, 22], 4: [6, 26], 5: [6, 30],
  6: [6, 34], 7: [6, 22, 38], 8: [6, 24, 42], 9: [6, 26, 46], 10: [6, 28, 50],
};

/* Le niveau de correction tel qu'il s'écrit dans le code lui-même. */
const BITS_NIVEAU = { L: 1, M: 0, Q: 3, H: 2 };


/* --------------------------------------------------------------------------
   Arithmétique de Reed-Solomon, dans le corps à 256 éléments
   C'est elle qui rend le code lisible malgré une rayure.
   -------------------------------------------------------------------------- */

const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i++) {
    EXP[i] = x;
    LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
}

const multiplier = (a, b) => (a === 0 || b === 0 ? 0 : EXP[LOG[a] + LOG[b]]);

function generateur(degre) {
  let poly = [1];
  for (let i = 0; i < degre; i++) {
    const suivant = new Array(poly.length + 1).fill(0);
    for (let j = 0; j < poly.length; j++) {
      suivant[j] ^= poly[j];
      suivant[j + 1] ^= multiplier(poly[j], EXP[i]);
    }
    poly = suivant;
  }
  return poly;
}

function correction(donnees, degre) {
  const gen = generateur(degre);
  const reste = [...donnees, ...new Array(degre).fill(0)];
  for (let i = 0; i < donnees.length; i++) {
    const coef = reste[i];
    if (coef === 0) continue;
    for (let j = 0; j < gen.length; j++) reste[i + j] ^= multiplier(gen[j], coef);
  }
  return reste.slice(donnees.length);
}


/* --------------------------------------------------------------------------
   Des octets aux mots de code
   -------------------------------------------------------------------------- */

const capacite = (version, niveau) =>
  BLOCS[version][niveau][1].reduce((total, [n, mots]) => total + n * mots, 0);

/* Mode octet : l'adresse contient des minuscules, que le mode
   alphanumérique, plus compact, ne connaît pas. */
function choisirVersion(octets, niveau) {
  for (let version = 1; version <= 10; version++) {
    const bitsCompte = version <= 9 ? 8 : 16;
    if (4 + bitsCompte + octets.length * 8 <= capacite(version, niveau) * 8) return version;
  }
  throw new Error("Adresse trop longue pour ce script (version 10 au plus).");
}

function motsDeCode(octets, version, niveau) {
  const bits = [];
  const pousser = (valeur, longueur) => {
    for (let i = longueur - 1; i >= 0; i--) bits.push((valeur >>> i) & 1);
  };

  pousser(0b0100, 4);
  pousser(octets.length, version <= 9 ? 8 : 16);
  for (const o of octets) pousser(o, 8);

  const total = capacite(version, niveau) * 8;
  pousser(0, Math.min(4, total - bits.length));
  while (bits.length % 8) bits.push(0);

  const donnees = [];
  for (let i = 0; i < bits.length; i += 8) {
    donnees.push(bits.slice(i, i + 8).reduce((acc, b) => (acc << 1) | b, 0));
  }
  for (let rembourrage = 0xec; donnees.length < total / 8; rembourrage ^= 0xec ^ 0x11) {
    donnees.push(rembourrage);
  }

  /* Découpe en blocs, correction de chaque bloc, puis entrelacement :
     les mots d'un même bloc sont dispersés sur tout le code, pour qu'une
     tache n'en emporte pas un bloc entier. */
  const [degre, groupes] = BLOCS[version][niveau];
  const blocs = [];
  let position = 0;
  for (const [nombre, mots] of groupes) {
    for (let i = 0; i < nombre; i++) {
      const bloc = donnees.slice(position, position + mots);
      position += mots;
      blocs.push({ donnees: bloc, correction: correction(bloc, degre) });
    }
  }

  const resultat = [];
  const plusLong = Math.max(...blocs.map((b) => b.donnees.length));
  for (let i = 0; i < plusLong; i++) {
    for (const b of blocs) if (i < b.donnees.length) resultat.push(b.donnees[i]);
  }
  for (let i = 0; i < degre; i++) {
    for (const b of blocs) resultat.push(b.correction[i]);
  }
  return resultat;
}


/* --------------------------------------------------------------------------
   La matrice

   modules[y][x] : vrai pour un module sombre. fonction[y][x] : vrai pour un
   module réservé aux repères — il ne reçoit pas de données et n'est pas
   masqué.
   -------------------------------------------------------------------------- */

function nouvelleMatrice(version) {
  const taille = version * 4 + 17;
  const grille = () => Array.from({ length: taille }, () => new Array(taille).fill(false));
  return { version, taille, modules: grille(), fonction: grille() };
}

const poser = (m, x, y, sombre) => {
  m.modules[y][x] = sombre;
  m.fonction[y][x] = true;
};

function dessinerReperes(m) {
  const { taille, version } = m;

  /* Lignes de cadence. */
  for (let i = 0; i < taille; i++) {
    poser(m, 6, i, i % 2 === 0);
    poser(m, i, 6, i % 2 === 0);
  }

  /* Les trois carrés de repérage, avec leur marge claire. */
  for (const [cx, cy] of [[3, 3], [taille - 4, 3], [3, taille - 4]]) {
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const x = cx + dx;
        const y = cy + dy;
        if (x < 0 || y < 0 || x >= taille || y >= taille) continue;
        const d = Math.max(Math.abs(dx), Math.abs(dy));
        poser(m, x, y, d !== 2 && d !== 4);
      }
    }
  }

  /* Motifs d'alignement, sauf là où ils recouvriraient un carré de
     repérage. */
  const centres = ALIGNEMENTS[version];
  const n = centres.length;
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      if ((i === 0 && j === 0) || (i === 0 && j === n - 1) || (i === n - 1 && j === 0)) continue;
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          poser(m, centres[i] + dx, centres[j] + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
        }
      }
    }
  }

  dessinerFormat(m, "L", 0);
  dessinerVersion(m);
}

const bit = (valeur, i) => ((valeur >>> i) & 1) === 1;

/* Le niveau de correction et le masque, écrits deux fois dans le code :
   si l'une des deux copies est abîmée, l'autre suffit. */
function dessinerFormat(m, niveau, masque) {
  const donnee = (BITS_NIVEAU[niveau] << 3) | masque;
  let reste = donnee;
  for (let i = 0; i < 10; i++) reste = (reste << 1) ^ ((reste >>> 9) * 0x537);
  const bits = ((donnee << 10) | reste) ^ 0x5412;

  const { taille } = m;
  for (let i = 0; i <= 5; i++) poser(m, 8, i, bit(bits, i));
  poser(m, 8, 7, bit(bits, 6));
  poser(m, 8, 8, bit(bits, 7));
  poser(m, 7, 8, bit(bits, 8));
  for (let i = 9; i < 15; i++) poser(m, 14 - i, 8, bit(bits, i));

  for (let i = 0; i < 8; i++) poser(m, taille - 1 - i, 8, bit(bits, i));
  for (let i = 8; i < 15; i++) poser(m, 8, taille - 15 + i, bit(bits, i));
  poser(m, 8, taille - 8, true);
}

/* Le numéro de version, écrit à partir de la version 7 seulement. */
function dessinerVersion(m) {
  if (m.version < 7) return;
  let reste = m.version;
  for (let i = 0; i < 12; i++) reste = (reste << 1) ^ ((reste >>> 11) * 0x1f25);
  const bits = (m.version << 12) | reste;
  for (let i = 0; i < 18; i++) {
    const a = m.taille - 11 + (i % 3);
    const b = Math.floor(i / 3);
    poser(m, a, b, bit(bits, i));
    poser(m, b, a, bit(bits, i));
  }
}

/* Les données se posent par colonnes de deux, en zigzag, de bas en haut
   puis de haut en bas, en sautant les repères. */
function placerDonnees(m, mots) {
  const { taille } = m;
  let i = 0;
  for (let droite = taille - 1; droite >= 1; droite -= 2) {
    if (droite === 6) droite = 5;
    for (let v = 0; v < taille; v++) {
      for (let j = 0; j < 2; j++) {
        const x = droite - j;
        const montant = ((droite + 1) & 2) === 0;
        const y = montant ? taille - 1 - v : v;
        if (m.fonction[y][x] || i >= mots.length * 8) continue;
        m.modules[y][x] = bit(mots[i >>> 3], 7 - (i & 7));
        i++;
      }
    }
  }
}


/* --------------------------------------------------------------------------
   Le masque

   Huit motifs d'inversion possibles. On les essaie tous et on garde celui
   qui évite les grands aplats et les faux carrés de repérage — ceux qui
   gênent un téléphone. Le choix ne change rien au contenu : n'importe quel
   masque donne un code valide, celui-ci donne le plus facile à lire.
   -------------------------------------------------------------------------- */

const MASQUES = [
  (x, y) => (x + y) % 2 === 0,
  (x, y) => y % 2 === 0,
  (x, y) => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
  (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
  (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];

function appliquerMasque(m, masque) {
  const regle = MASQUES[masque];
  for (let y = 0; y < m.taille; y++) {
    for (let x = 0; x < m.taille; x++) {
      if (!m.fonction[y][x] && regle(x, y)) m.modules[y][x] = !m.modules[y][x];
    }
  }
}

function penalite(m) {
  const { taille, modules } = m;
  let score = 0;

  const lignes = [];
  for (let y = 0; y < taille; y++) lignes.push(modules[y]);
  for (let x = 0; x < taille; x++) lignes.push(modules.map((rangee) => rangee[x]));

  for (const ligne of lignes) {
    /* Règle 1 : suites de cinq modules ou plus de même couleur. */
    let suite = 1;
    for (let i = 1; i <= taille; i++) {
      if (i < taille && ligne[i] === ligne[i - 1]) {
        suite++;
      } else {
        if (suite >= 5) score += 3 + (suite - 5);
        suite = 1;
      }
    }
    /* Règle 3 : motifs qui imitent un carré de repérage. */
    for (let i = 0; i + 11 <= taille; i++) {
      const extrait = ligne.slice(i, i + 11).map((s) => (s ? 1 : 0)).join("");
      if (extrait === "10111010000" || extrait === "00001011101") score += 40;
    }
  }

  /* Règle 2 : carrés de deux sur deux d'une même couleur. */
  for (let y = 0; y + 1 < taille; y++) {
    for (let x = 0; x + 1 < taille; x++) {
      const c = modules[y][x];
      if (c === modules[y][x + 1] && c === modules[y + 1][x] && c === modules[y + 1][x + 1]) score += 3;
    }
  }

  /* Règle 4 : équilibre entre sombre et clair. */
  let sombres = 0;
  for (const rangee of modules) for (const s of rangee) if (s) sombres++;
  const ecart = Math.abs((sombres * 20) / (taille * taille) - 10);
  score += Math.floor(ecart) * 10;

  return score;
}


/* --------------------------------------------------------------------------
   Fabrication complète
   -------------------------------------------------------------------------- */

export function fabriquerQR(texte, niveau = "Q", masqueImpose = null) {
  const octets = [...new TextEncoder().encode(texte)];
  const version = choisirVersion(octets, niveau);
  const mots = motsDeCode(octets, version, niveau);

  const essayer = (masque) => {
    const m = nouvelleMatrice(version);
    dessinerReperes(m);
    placerDonnees(m, mots);
    appliquerMasque(m, masque);
    dessinerFormat(m, niveau, masque);
    return m;
  };

  if (masqueImpose !== null) return { ...essayer(masqueImpose), masque: masqueImpose, niveau };

  let meilleur = null;
  for (let masque = 0; masque < 8; masque++) {
    const m = essayer(masque);
    const score = penalite(m);
    if (!meilleur || score < meilleur.score) meilleur = { ...m, masque, score, niveau };
  }
  return meilleur;
}


/* --------------------------------------------------------------------------
   Sorties

   La marge claire de quatre modules fait partie du code : sans elle, un
   téléphone ne trouve pas les bords. Elle est comprise dans les deux
   fichiers.
   -------------------------------------------------------------------------- */

const MARGE = 4;

/* SVG : les modules sombres seulement, fusionnés en bandes horizontales,
   SANS fond. C'est voulu pour la gravure : LightBurn graverait un
   rectangle de fond. Sur le bois ou le carton, le clair est la matière,
   le sombre est la gravure. */
function enSVG(m) {
  const cote = m.taille + MARGE * 2;
  const traces = [];
  for (let y = 0; y < m.taille; y++) {
    let x = 0;
    while (x < m.taille) {
      if (!m.modules[y][x]) { x++; continue; }
      let fin = x;
      while (fin < m.taille && m.modules[y][fin]) fin++;
      traces.push(`M${x + MARGE} ${y + MARGE}h${fin - x}v1h-${fin - x}z`);
      x = fin;
    }
  }
  return `<?xml version="1.0" encoding="UTF-8"?>
<!-- QR code — version ${m.version}, correction ${m.niveau}, masque ${m.masque}.
     Fabriqué par scripts/qr.mjs. Une unité = un module ; marge claire de
     ${MARGE} modules comprise. Pas de fond, exprès : voir le script. -->
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${cote} ${cote}" width="${cote}mm" height="${cote}mm" shape-rendering="crispEdges">
  <path fill="#000000" d="${traces.join("")}"/>
</svg>
`;
}

/* PNG : fond blanc, pour l'impression et l'aperçu. Écrit à la main —
   en-tête, compression par zlib, sommes de contrôle CRC — pour ne rien
   ajouter au projet. */
const TABLE_CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(octets) {
  let c = 0xffffffff;
  for (const o of octets) c = TABLE_CRC[(c ^ o) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function morceau(type, donnees) {
  const longueur = Buffer.alloc(4);
  longueur.writeUInt32BE(donnees.length);
  const corps = Buffer.concat([Buffer.from(type, "ascii"), donnees]);
  const somme = Buffer.alloc(4);
  somme.writeUInt32BE(crc32(corps));
  return Buffer.concat([longueur, corps, somme]);
}

function enPNG(m, pixelsParModule) {
  const cote = (m.taille + MARGE * 2) * pixelsParModule;
  const brut = Buffer.alloc((cote + 1) * cote);
  for (let py = 0; py < cote; py++) {
    brut[py * (cote + 1)] = 0;
    const y = Math.floor(py / pixelsParModule) - MARGE;
    for (let px = 0; px < cote; px++) {
      const x = Math.floor(px / pixelsParModule) - MARGE;
      const sombre = x >= 0 && y >= 0 && x < m.taille && y < m.taille && m.modules[y][x];
      brut[py * (cote + 1) + 1 + px] = sombre ? 0 : 255;
    }
  }
  const entete = Buffer.alloc(13);
  entete.writeUInt32BE(cote, 0);
  entete.writeUInt32BE(cote, 4);
  entete[8] = 8;
  entete[9] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    morceau("IHDR", entete),
    morceau("IDAT", deflateSync(brut)),
    morceau("IEND", Buffer.alloc(0)),
  ]);
}


/* --------------------------------------------------------------------------
   Ligne de commande
   -------------------------------------------------------------------------- */

const lancement = process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, "/").split("/").pop());

if (lancement) {
  const args = process.argv.slice(2);
  const option = (nom, defaut) => {
    const i = args.indexOf(nom);
    return i >= 0 ? args[i + 1] : defaut;
  };
  const positionnels = args.filter((a, i) => !a.startsWith("--") && !args[i - 1]?.startsWith("--"));
  const [adresse, sortie] = positionnels;

  if (!adresse || !sortie) {
    console.error("\n  Usage : node scripts/qr.mjs <adresse> <dossier-de-sortie> [--niveau Q] [--module 20]\n");
    process.exit(1);
  }

  const niveau = option("--niveau", "Q").toUpperCase();
  if (!BITS_NIVEAU.hasOwnProperty(niveau)) {
    console.error(`\n  Niveau inconnu : ${niveau}. Choisir L, M, Q ou H.\n`);
    process.exit(1);
  }
  const pixels = Number(option("--module", "20"));

  const qr = fabriquerQR(adresse, niveau);
  mkdirSync(sortie, { recursive: true });
  writeFileSync(join(sortie, "qr-code.svg"), enSVG(qr));
  writeFileSync(join(sortie, "qr-code.png"), enPNG(qr, pixels));

  const cote = qr.taille + MARGE * 2;
  console.log(`
  Adresse    ${adresse}
  Version    ${qr.version} — ${qr.taille} × ${qr.taille} modules, ${cote} avec la marge
  Correction ${niveau}, masque ${qr.masque}
  Fichiers   ${join(sortie, "qr-code.svg")}
             ${join(sortie, "qr-code.png")} (${cote * pixels} px de côté)

  À 3 cm de côté, un module mesure ${(30 / cote).toFixed(2)} mm.
  AVANT D'IMPRIMER OU DE GRAVER : le scanner avec un téléphone.
`);
}
