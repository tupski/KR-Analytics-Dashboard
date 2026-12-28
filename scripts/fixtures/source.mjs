import { createServer } from 'node:http';

const start = new Date(Date.now() - 4 * 3600000);
const rows = [1, 2, 3].map(id => ({
  id, customer_name: 'Fixture', marketing_name: 'Fixture', input_by: 'fixture',
  apartment_location: 'Fixture', room_number: '101', rental_duration: id,
  cash_amount: 10000 * id, transfer_amount: 0, marketing_fee: 0,
  created_at: start.toISOString(), checkin_at: start.toISOString(),
  checkout_at: new Date(start.getTime() + id * 3600000).toISOString()
}));

createServer((req, res) => {
  const { pathname, searchParams } = new URL(req.url, 'http://fixture');
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405).end();
    return;
  }
  res.setHeader('Content-Type', 'application/json');
  if (pathname === '/auth/v1/user') {
    res.end(JSON.stringify({ id: '11111111-1111-4111-8111-111111111111', email: 'admin@example.invalid', role: 'authenticated', app_metadata: {}, user_metadata: {} }));
    return;
  }
  if (pathname === '/rest/v1/user_roles') {
    res.end(JSON.stringify({ role: 'super_admin' }));
    return;
  }
  if (!pathname.startsWith('/rest/v1/')) return res.writeHead(404).end();
  const table = pathname.slice('/rest/v1/'.length);
  const after = Number((searchParams.get('id') || 'gt.0').replace(/^gt\./, ''));
  const offset = Number(searchParams.get('offset') || 0);
  const limit = Number(searchParams.get('limit') || 100);
  const all = table === 'transactions' ? rows.filter(row => row.id > after) : [];
  const batch = all.slice(offset, offset + limit);
  res.setHeader('Content-Range', batch.length ? offset + '-' + (offset + batch.length - 1) + '/' + all.length : '*/0');
  console.log(table, offset, limit, batch.length);
  res.end(JSON.stringify(batch));
}).listen(8080, '0.0.0.0');
