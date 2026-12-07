// Vercel Serverless entry: the Express app runs as one function.
// vercel.json rewrites /api/:path* here; static files come from /public;
// /g/:code is rewritten here too (the app's OG-share route handles it),
// NOT to /index.html.
import app from '../app.js';

export default app;
