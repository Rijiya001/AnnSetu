const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = __dirname;
const PORT = Number(process.env.PORT || 3000);
const RESOURCE = '9ef84268-d588-465a-a308-a864a43d0070';
const PUBLIC_FILES = new Set([
  'index.html',
  'styles.css',
  'fallback-data.js',
  'app.js',
  'favicon.svg',
  'favicon.ico'
]);
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.png': 'image/png'
};
const SECURITY_HEADERS = {
  'X-Frame-Options': 'SAMEORIGIN',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin'
};

function loadApiKey() {
  const fromEnv = (process.env.DATA_GOV_IN_API_KEY || '').trim().replace(/^["']|["']$/g, '');
  if (fromEnv) return fromEnv;
  try {
    const raw = fs.readFileSync(path.join(ROOT, '.env'), 'utf8');
    const match = raw.match(/^\s*DATA_GOV_IN_API_KEY\s*=\s*(.+)\s*$/m);
    if (match) return match[1].trim().replace(/^["']|["']$/g, '');
  } catch (_) {}
  return '';
}

const currentKey = loadApiKey();

function sanitizeParam(raw) {
  return String(raw || '')
    .trim()
    .slice(0, 64)
    .replace(/[^\p{L}\p{N}\s.,()/&'-]/gu, '');
}

async function route(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('Method not allowed');
  }

  const url = new URL(req.url, 'http://localhost');

  if (url.pathname === '/api/prices') {
    res.setHeader('Cache-Control', 'no-store');
    const cleanParams = {
      commodity: sanitizeParam(url.searchParams.get('commodity')),
      state: sanitizeParam(url.searchParams.get('state')),
      district: sanitizeParam(url.searchParams.get('district'))
    };

    if (currentKey) {
      const api = new URL(`https://api.data.gov.in/resource/${RESOURCE}`);
      api.searchParams.set('api-key', currentKey);
      api.searchParams.set('format', 'json');
      api.searchParams.set('limit', '1000');

      for (const field of ['commodity', 'state', 'district']) {
        let value = cleanParams[field];
        if (value) {
          // AGMARKNET data.gov.in filters are case-sensitive. Capitalize first letter of each word if lowercase.
          if (value.toLowerCase() === value) {
            value = value.replace(/\b[a-z]/g, c => c.toUpperCase());
          }
          api.searchParams.set(`filters[${field}]`, value);
        }
      }

      try {
        const activeFilters = ['commodity', 'state', 'district']
          .filter(f => api.searchParams.has(`filters[${f}]`))
          .map(f => `${f}=${api.searchParams.get(`filters[${f}]`)}`)
          .join(', ');
        console.log(`[API] Requesting official AGMARKNET data${activeFilters ? ` (${activeFilters})` : ''}...`);

        const upstream = await fetch(api, {
          headers: { Accept: 'application/json' },
          signal: AbortSignal.timeout(10000)
        });
        const body = await upstream.text();

        if (upstream.ok) {
          try {
            const parsed = JSON.parse(body);
            if (Array.isArray(parsed.records) && parsed.records.length > 0) {
              console.log(`[API] Received ${parsed.records.length} records from data.gov.in.`);
              res.writeHead(200, {
                ...SECURITY_HEADERS,
                'Content-Type': 'application/json; charset=utf-8',
                'Cache-Control': 'no-store'
              });
              return res.end(body);
            }
          } catch (_) {}
        }
        console.warn(`[API] data.gov.in responded with non-JSON or status ${upstream.status}. Serving latest reported fallback data.`);
      } catch (error) {
        console.warn(`[API] Upstream request failed (${error.message}). Serving latest reported fallback data.`);
      }
    } else {
      console.warn('[API] DATA_GOV_IN_API_KEY not configured. Serving latest reported fallback data.');
    }

    // Fallback: serve authentic latest reported benchmark records
    let fallback = [];
    try {
      fallback = require('./fallback-data.js');
    } catch (_) {}

    const reqCrop = cleanParams.commodity.toLowerCase();
    const reqState = cleanParams.state.toLowerCase();
    const reqDist = cleanParams.district.toLowerCase();

    if (reqCrop) fallback = fallback.filter(r => (r.commodity || '').toLowerCase().includes(reqCrop) || reqCrop.includes((r.commodity || '').toLowerCase()));
    if (reqState) fallback = fallback.filter(r => (r.state || '').toLowerCase() === reqState);
    if (reqDist) fallback = fallback.filter(r => (r.district || '').toLowerCase() === reqDist);

    res.writeHead(200, {
      ...SECURITY_HEADERS,
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store'
    });
    return res.end(JSON.stringify({ status: 'ok', records: fallback, total: fallback.length, is_fallback: true }));
  }

  let requestedPath = '';
  try {
    requestedPath = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
  } catch (_) {
    res.writeHead(400, SECURITY_HEADERS);
    return res.end('Bad request');
  }

  const relativeName = requestedPath.replace(/^\/+/, '');
  if (!PUBLIC_FILES.has(relativeName)) {
    res.writeHead(404, SECURITY_HEADERS);
    return res.end('Not found');
  }

  const file = path.join(ROOT, relativeName);
  fs.readFile(file, (err, content) => {
    if (err) {
      res.writeHead(404, SECURITY_HEADERS);
      return res.end('Not found');
    }
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      'Content-Type': MIME[path.extname(file)] || 'application/octet-stream'
    });
    res.end(content);
  });
}

function startServer(port, maxAttempts = 10) {
  const server = http.createServer((req, res) => {
    route(req, res).catch((err) => {
      console.error('Server error handling request:', err);
      if (!res.headersSent) res.writeHead(500);
      res.end('Server error');
    });
  });

  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      if (maxAttempts > 0) {
        console.warn(`[Ann Setu] Port ${port} is in use. Trying port ${port + 1}...`);
        startServer(port + 1, maxAttempts - 1);
      } else {
        console.error(`\n[Ann Setu] Error: Ports ${PORT} through ${port} are all in use.`);
        console.error('To free port 3000 on Windows PowerShell:');
        console.error('  Stop-Process -Id (Get-NetTCPConnection -LocalPort 3000).OwningProcess -Force');
        console.error('Or in Windows Command Prompt:');
        console.error('  netstat -ano | findstr :3000');
        console.error('  taskkill /PID <PID> /F\n');
        process.exit(1);
      }
    } else {
      console.error('[Ann Setu] Server error:', err);
      process.exit(1);
    }
  });

  server.listen(port, () => {
    console.log(`\n======================================================`);
    console.log(`  🌱 Ann Setu Mandi Prices Server is running!`);
    console.log(`  Local URL: http://localhost:${port}`);
    console.log(`  Source: Official AGMARKNET API (data.gov.in)`);
    console.log(`======================================================\n`);
  });
}

if (require.main === module) {
  startServer(PORT);
}

module.exports = { route, startServer };
