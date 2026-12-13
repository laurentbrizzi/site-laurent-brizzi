#!/usr/bin/env node
/* ==========================================================================
   notice-pdf.mjs — fabriquer la notice du kit en PDF, à imprimer.

   Le PDF n'est pas un second document : c'est la page
   notice/basilique-kit/ imprimée par Chrome. Un texte corrigé dans la
   page passe dans le PDF en relançant ce script, et les deux notices ne
   peuvent pas se contredire.

   Chrome est lancé en « mouvement réduit » : la page sert alors ses
   images fixes au lieu des animations. La mise en page d'impression est
   dans assets/css/kit.css, rubrique « La notice imprimée ».

   Le script
   - fabrique dans un fichier temporaire, et ne remplace le livrable que
     si les huit images des étapes y sont ;
   - écrit lui-même le poids et le nombre de pages à côté du lien de
     téléchargement, en haut de la notice.

   USAGE   (le serveur local doit tourner : node scripts/serveur.mjs)

     node scripts/notice-pdf.mjs
   ========================================================================== */

import { existsSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const RACINE = join(dirname(fileURLToPath(import.meta.url)), "..");
const DOSSIER = join(RACINE, "notice", "basilique-kit");
const ADRESSE = "http://localhost:8000/notice/basilique-kit/";
const LIVRABLE = join(DOSSIER, "notice-montage-basilique-kit.pdf");
const TEMPORAIRE = join(DOSSIER, "notice-en-cours.pdf");
const PAGE = join(DOSSIER, "index.html");

/* Une image par étape. S'il en manque, Chrome a imprimé trop tôt. */
const IMAGES_ATTENDUES = 8;

function sortir(message) {
  console.error("\n  " + message + "\n");
  process.exit(1);
}

const chrome = [
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
  `${process.env.LOCALAPPDATA ?? ""}\\Google\\Chrome\\Application\\chrome.exe`,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
].find((p) => p && existsSync(p)) ?? sortir("Chrome est introuvable.");

try {
  const reponse = await fetch(ADRESSE, { method: "HEAD" });
  if (!reponse.ok) throw new Error(String(reponse.status));
} catch {
  sortir("Le serveur local ne répond pas sur " + ADRESSE +
         "\n  Lancez-le d'abord :  node scripts/serveur.mjs");
}

if (existsSync(TEMPORAIRE)) unlinkSync(TEMPORAIRE);

execFileSync(chrome, [
  "--headless",
  "--disable-gpu",
  "--no-pdf-header-footer",
  "--force-prefers-reduced-motion",
  "--virtual-time-budget=30000",
  `--print-to-pdf=${TEMPORAIRE}`,
  ADRESSE,
], { stdio: "ignore" });

if (!existsSync(TEMPORAIRE)) sortir("Chrome n'a rien écrit. Relancez.");

const brut = readFileSync(TEMPORAIRE, "latin1");
const pages = (brut.match(/\/Type\s*\/Page[^s]/g) ?? []).length;
const images = (brut.match(/\/Subtype\s*\/Image/g) ?? []).length;
const octets = statSync(TEMPORAIRE).size;

if (pages === 0 || images < IMAGES_ATTENDUES) {
  unlinkSync(TEMPORAIRE);
  sortir(`PDF incomplet (${images} image(s) sur ${IMAGES_ATTENDUES}, ${pages} page(s)).` +
         "\n  L'ancienne notice n'a PAS été remplacée. Relancez.");
}

renameSync(TEMPORAIRE, LIVRABLE);

/* Le poids, écrit comme à côté des autres PDF du site. */
const poids = octets < 1024 * 1024
  ? Math.round(octets / 1024) + "&nbsp;Ko"
  : (octets / 1024 / 1024).toFixed(1).replace(".", ",") + "&nbsp;Mo";
const mention = `PDF, ${pages}&nbsp;pages A4, ${poids}`;

const html = readFileSync(PAGE, "utf8");
const motif = /(<p class="notice-pdf">[\s\S]*?<span class="mono lien-fichier">)[\s\S]*?(<\/span>)/;
if (!motif.test(html)) sortir("Le lien de téléchargement est introuvable dans la page.");
writeFileSync(PAGE, html.replace(motif, `$1${mention}$2`));

console.log(`\n  Notice à jour : ${pages} pages, ${images} images, ${poids.replace("&nbsp;", " ")}.\n`);
