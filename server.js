// Local dev server entry: `node server.js` (PORT env, default 3000).
import app from './app.js';

const PORT = Number(process.env.PORT || 3000);
app.listen(PORT, () => {
  console.log(`Shotak listening on http://127.0.0.1:${PORT}`);
});
