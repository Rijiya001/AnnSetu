const RESOURCE = '9ef84268-d588-465a-a308-a864a43d0070';
const ALLOWED_ORIGIN = 'https://annsetu-gov.netlify.app';

let fallbackRecords = [];
try {
  fallbackRecords = require('./fallback-data.js');
} catch (_) {
  try { fallbackRecords = require('../../fallback-data.js'); } catch (_) {}
}

function sanitizeParam(raw) {
  return String(raw || '')
    .trim()
    .slice(0, 64)
    .replace(/[^\p{L}\p{N}\s.,()/&'-]/gu, '');
}

exports.handler = async function (event) {
  const headers = {
    'Access-Control-Allow-Origin': ALLOWED_ORIGIN,
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Content-Type': 'application/json; charset=utf-8',
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'public, s-maxage=300, stale-while-revalidate=600'
  };

  if (event.httpMethod === 'OPTIONS') {
    return {
      statusCode: 204,
      headers,
      body: ''
    };
  }

  if (event.httpMethod !== 'GET' && event.httpMethod !== 'HEAD') {
    return {
      statusCode: 405,
      headers,
      body: JSON.stringify({ error: 'Method not allowed' })
    };
  }

  const params = event.queryStringParameters || {};
  const cleanParams = {
    commodity: sanitizeParam(params.commodity),
    state: sanitizeParam(params.state),
    district: sanitizeParam(params.district)
  };

  function filterFallback() {
    let list = fallbackRecords || [];
    if (cleanParams.commodity) {
      const c = cleanParams.commodity.toLowerCase();
      list = list.filter(r => (r.commodity || '').toLowerCase().includes(c) || c.includes((r.commodity || '').toLowerCase()));
    }
    if (cleanParams.state) {
      const s = cleanParams.state.toLowerCase();
      list = list.filter(r => (r.state || '').toLowerCase() === s);
    }
    if (cleanParams.district) {
      const d = cleanParams.district.toLowerCase();
      list = list.filter(r => (r.district || '').toLowerCase() === d);
    }
    return list;
  }

  const apiKey = (process.env.DATA_GOV_IN_API_KEY || '').trim().replace(/^["']|["']$/g, '');
  if (apiKey) {
    const api = new URL(`https://api.data.gov.in/resource/${RESOURCE}`);
    api.searchParams.set('api-key', apiKey);
    api.searchParams.set('format', 'json');
    api.searchParams.set('limit', '1000');

    for (const field of ['commodity', 'state', 'district']) {
      let value = cleanParams[field];
      if (value) {
        if (value.toLowerCase() === value) {
          value = value.replace(/\b[a-z]/g, c => c.toUpperCase());
        }
        api.searchParams.set(`filters[${field}]`, value);
      }
    }

    try {
      const upstream = await fetch(api, {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(5000)
      });

      if (upstream.ok) {
        const body = await upstream.text();
        try {
          const parsed = JSON.parse(body);
          if (Array.isArray(parsed.records) && parsed.records.length > 0) {
            return {
              statusCode: 200,
              headers,
              body
            };
          }
        } catch (_) {}
      }
    } catch (_) {}
  }

  // If API key is unset, data.gov.in is down (e.g. 502 Bad Gateway), closed, or times out:
  // Serve authentic latest reported AGMARKNET records gracefully with HTTP 200!
  const safeRecords = filterFallback();
  return {
    statusCode: 200,
    headers,
    body: JSON.stringify({
      status: 'ok',
      total: safeRecords.length,
      records: safeRecords,
      is_fallback: true
    })
  };
};
