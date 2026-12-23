// Export GPX.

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

/**
 * Ouvre le fichier par un simple lien de téléchargement. Surtout pas navigator.share() : sur iPhone,
 * c'est l'aperçu du fichier qui propose « Ouvrir dans Suunto », pas le menu Partager.
 */
export function saveFile(text, filename) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'application/gpx+xml' }));
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000); // l'aperçu peut relire le fichier un peu plus tard
}
