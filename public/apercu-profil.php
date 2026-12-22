<?php
// Aperçu d'un profil partagé (WhatsApp, iMessage, Instagram…) : ces robots n'exécutent pas le JavaScript.
// .htaccess n'envoie ici que les robots d'aperçu ; les visiteurs reçoivent toujours l'application.
// ?p=<nom court ou identifiant> → balises d'aperçu ; &image=1 → logo réduit en JPEG 600 × 600.
declare(strict_types=1);
ini_set('display_errors', '0');
const SITE = 'https://blade-hairstyle.com';
const API = 'https://qgtbedvpxpadpqxrkzzx.supabase.co';
// Clé publique « anon », la même que dans le JavaScript du site : elle ne donne que les droits d'un visiteur.
const KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InFndGJlZHZweHBhZHBxeHJrenp4Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3NTg1MzA1NjMsImV4cCI6MjA3NDEwNjU2M30.hxSXPVkcDcaY8Siv8RQcg1KyExDxBgaOP-qEtWtL_Vc';

function call(string $path, ?array $body = null): ?string {
  $c = curl_init(API . $path);
  curl_setopt_array($c, [
    CURLOPT_RETURNTRANSFER => true, CURLOPT_CONNECTTIMEOUT => 3, CURLOPT_TIMEOUT => 6, CURLOPT_FOLLOWLOCATION => false,
    CURLOPT_HTTPHEADER => ['apikey: ' . KEY, 'Authorization: Bearer ' . KEY, 'Content-Type: application/json'],
  ]);
  if ($body !== null) curl_setopt($c, CURLOPT_POSTFIELDS, json_encode($body));
  $out = curl_exec($c);
  return is_string($out) && curl_getinfo($c, CURLINFO_RESPONSE_CODE) === 200 ? $out : null;
}

/** Logo recadré au carré comme la pastille du profil, sur fond blanc ; null si l'image est absente, trop grande ou illisible. */
function logo(string $path): ?string {
  $cache = sys_get_temp_dir() . '/blade-apercu-' . md5($path) . '.jpg';
  if (is_file($cache) && ($hit = file_get_contents($cache))) return $hit;
  $raw = call('/storage/v1/object/authenticated/blade-provider-media/' . implode('/', array_map('rawurlencode', explode('/', $path))));
  $size = $raw ? @getimagesizefromstring($raw) : false;
  if (!$size || $size[0] * $size[1] > 20000000) return null;
  @ini_set('memory_limit', '256M');
  $src = @imagecreatefromstring($raw);
  if (!$src) return null;
  $side = min($size[0], $size[1]);
  $img = imagecreatetruecolor(600, 600);
  imagefill($img, 0, 0, imagecolorallocate($img, 255, 255, 255));
  imagecopyresampled($img, $src, 0, 0, intdiv($size[0] - $side, 2), intdiv($size[1] - $side, 2), 600, 600, $side, $side);
  ob_start(); imagejpeg($img, null, 85); $jpg = (string) ob_get_clean();
  @file_put_contents($cache, $jpg, LOCK_EX);
  return $jpg;
}

$ref = is_string($_GET['p'] ?? null) ? $_GET['p'] : '';
$raw = preg_match('/^[A-Za-z0-9-]{1,60}$/', $ref) ? call('/rest/v1/rpc/blade_profile_link', ['p_ref' => $ref]) : null;
$pro = $raw ? json_decode($raw, true) : null;

if (isset($_GET['image'])) {
  $jpg = !empty($pro['logo_path']) ? logo($pro['logo_path']) : null;
  if ($jpg === null) { header('Location: ' . SITE . '/blade/og-image.png', true, 302); exit; }
  header('Content-Type: image/jpeg');
  header('Cache-Control: public, max-age=86400');
  echo $jpg; exit;
}

$e = fn (string $s): string => htmlspecialchars($s, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
$has = !empty($pro['logo_path']);
$url = SITE . '/blade' . ($pro ? '/profil/' . $pro['slug'] : '');
$title = $pro ? $pro['name'] . ' sur BLADE' : 'BLADE — Réserve ton coiffeur';
$text = $pro ? (!empty($pro['city']) ? $pro['city'] . ' · ' : '') . 'Vois ses réalisations et ses prix, puis réserve ton créneau en ligne.'
  : 'Trouve un coiffeur à domicile ou près de chez toi et réserve ton créneau en ligne.';
// Le numéro change avec le logo, pour que les messageries reprennent la nouvelle image.
$image = $has ? SITE . '/blade/apercu/' . $pro['slug'] . '.jpg?v=' . substr(md5($pro['logo_path']), 0, 8) : SITE . '/blade/og-image.png';
if (!$pro) http_response_code($raw === null ? 503 : 404);
header('Content-Type: text/html; charset=utf-8');
header('Cache-Control: no-cache');
header('Vary: User-Agent');
?>
<!doctype html>
<html lang="fr"><head><meta charset="utf-8">
<title><?= $e($title) ?></title>
<meta name="description" content="<?= $e($text) ?>">
<link rel="canonical" href="<?= $e($url) ?>">
<meta property="og:type" content="website">
<meta property="og:site_name" content="BLADE Hairstyle">
<meta property="og:locale" content="fr_FR">
<meta property="og:title" content="<?= $e($title) ?>">
<meta property="og:description" content="<?= $e($text) ?>">
<meta property="og:url" content="<?= $e($url) ?>">
<meta property="og:image" content="<?= $e($image) ?>">
<?php if ($has): ?><meta property="og:image:type" content="image/jpeg"><meta property="og:image:width" content="600"><meta property="og:image:height" content="600"><?php endif ?>

<meta name="twitter:card" content="<?= $has ? 'summary' : 'summary_large_image' ?>">
</head><body><a href="<?= $e($url) ?>"><?= $e($title) ?></a></body></html>
