// Copies Leaflet's distributable files from node_modules into public/vendor/leaflet
// so the app can self-host Leaflet (no third-party script origin needed in the CSP).
const fs = require('fs');
const path = require('path');

const src = path.join(__dirname, '..', 'node_modules', 'leaflet', 'dist');
const dest = path.join(__dirname, '..', 'public', 'vendor', 'leaflet');

fs.mkdirSync(path.join(dest, 'images'), { recursive: true });
for (const file of ['leaflet.js', 'leaflet.js.map', 'leaflet.css']) {
  fs.copyFileSync(path.join(src, file), path.join(dest, file));
}
for (const file of fs.readdirSync(path.join(src, 'images'))) {
  fs.copyFileSync(path.join(src, 'images', file), path.join(dest, 'images', file));
}
console.log('Leaflet copied to public/vendor/leaflet');
