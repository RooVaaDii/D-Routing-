// Export GPX : partage natif sur téléphone (Strava, Garmin, Fichiers…), téléchargement ailleurs.

export function toGpx(route, name = 'Parcours D+') {
  const esc = (s) => s.replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]));
  const pts = [];
  for (let i = 0; i < route.lat.length; i++) {
    pts.push(`      <trkpt lat="${route.lat[i].toFixed(6)}" lon="${route.lon[i].toFixed(6)}"><ele>${route.ele[i].toFixed(1)}</ele></trkpt>`);
  }
  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="D+ Routing (OpenStreetMap)" xmlns="http://www.topografix.com/GPX/1/1">
  <metadata><name>${esc(name)}</name></metadata>
  <trk>
    <name>${esc(name)}</name>
    <type>running</type>
    <trkseg>
${pts.join('\n')}
    </trkseg>
  </trk>
</gpx>
`;
}

/** Propose le fichier à l'utilisateur. */
export async function saveFile(text, filename, { share = false } = {}) {
  const file = new File([text], filename, { type: 'application/gpx+xml' });
  if (share && navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file] }); return; } catch (e) { if (e.name === 'AbortError') return; } // sinon : téléchargement
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}
