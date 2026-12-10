import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const env = process.env;

const username = env.APP_USERNAME;
const password = env.APP_PASSWORD;
if (!username || !password) {
  console.error('APP_USERNAME und APP_PASSWORD müssen gesetzt sein.');
  process.exit(1);
}
if (password.length < 10) {
  console.warn('Warnung: APP_PASSWORD ist kürzer als 10 Zeichen. Für den Zugriff aus dem Internet bitte ein langes Passwort verwenden.');
}

const app = createApp({
  dataDir: env.DATA_DIR || path.join(root, 'data'),
  username,
  password,
  maxUploadMb: Number(env.MAX_UPLOAD_MB) || 50,
  staticDir: path.join(root, 'dist'),
  publicUrl: env.PUBLIC_URL || null,
  timeZone: env.TZ || 'Europe/Berlin',
  google: { clientId: env.GOOGLE_CLIENT_ID || null, clientSecret: env.GOOGLE_CLIENT_SECRET || null },
});
app.locals.google.start();

const port = Number(env.PORT) || 3000;
const server = app.listen(port, () => console.log(`ToDo-App läuft auf Port ${port}`));

const shutdown = () => {
  server.close(() => {
    app.locals.db.close();
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 5000).unref();
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
