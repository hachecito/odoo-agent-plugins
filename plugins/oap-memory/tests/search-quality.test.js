'use strict';
// Does the search still find the right entry as the memory grows? 16 known lessons hidden among 1,000 invented ones,
// asked for in several ways. The data is made up: use it to notice a change for the worse, not as a real hit rate.
const test = require('node:test');
const assert = require('node:assert');
const { stem, termFrequencies } = require('../scripts/lib/knowledge/index');
const { search } = require('../scripts/lib/knowledge/search');

// [category, tags, title, summary, same words, other word forms, Spanish task plus the terms the recall skill asks for]
const LESSONS = [
  ['odoo', ['stock', 'lots'], 'Duplicate lot names are rejected on validation', 'Lot constraint is per company, product and name; re-imported lot fails',
    'duplicate lot rejected validation', 'importing duplicated lots fails validating', 'error al importar lotes repetidos; import duplicate lots serial stock.lot constraint'],
  ['odoo', ['qweb', 'report'], 'Report header overlaps the body on wkhtmltopdf', 'Paper format header spacing must grow with the logo height',
    'report header overlaps body', 'overlapping headers in printed reports', 'la cabecera del informe pisa el contenido; pdf report header overlap paperformat'],
  ['odoo', ['cron'], 'Scheduled action stops after repeated timeout', 'Cron is deactivated after failures; commit in batches',
    'scheduled action timeout', 'scheduled actions timing out', 'la accion planificada se desactiva sola; cron scheduled action ir.cron deactivated'],
  ['odoo', ['portal', 'security'], 'Portal user cannot read invoice without access token', 'Use the token of portal.mixin instead of a new record rule',
    'portal user read invoice access', 'portal users reading invoices', 'el cliente no ve su factura; portal invoice access token account.move'],
  ['migration', ['openupgrade'], 'Renamed field loses data unless rename runs in pre script', 'Use rename_fields before the module loads',
    'renamed field loses data', 'renaming fields losing values', 'se pierden datos al renombrar un campo; migration rename field pre-migrate data loss'],
  ['odoo', ['website'], 'Website snippet option needs assets rebuilt', 'Clear the frontend bundle attachment after editing the snippet scss',
    'website snippet assets', 'snippets not rebuilding bundles', 'los estilos del bloque web no cambian; website snippet scss assets bundle'],
  ['tests', ['tours'], 'Tour fails when demo data is missing', 'Create the partner in setUpClass instead of relying on demo',
    'tour fails demo data', 'tours failing without demos', 'el tour falla sin datos de demostracion; test tour HttpCase demo data missing'],
  ['odoo-sh', ['deploy'], 'Staging build drops the enterprise submodule', 'Submodule url must use ssh and a deploy key',
    'staging build submodule', 'staging builds dropping submodules', 'la rama de pruebas no carga el submodulo; odoo.sh staging build submodule deploy key'],
  ['odoo', ['mrp'], 'Work order duration ignores the calendar of the work center', 'Set the calendar on the work center, not on the company',
    'work order duration calendar', 'work orders durations calendars', 'la duracion de la orden no respeta el horario; mrp workorder duration work center calendar'],
  ['odoo', ['tax'], 'Price included tax rounds per line', 'Switch company rounding to global to match the total',
    'tax rounds per line', 'taxes rounding on lines', 'el redondeo del impuesto no cuadra; tax rounding price included'],
  ['tooling', ['docker'], 'Container cannot reach postgres after restart', 'Wait for the healthcheck before starting the server',
    'container postgres restart', 'containers restarting cannot reach database', 'el contenedor no conecta; docker container postgres connection healthcheck'],
  ['odoo', ['payment'], 'Payment transaction stays pending when webhook url is http', 'Provider only calls https web.base.url',
    'payment transaction pending webhook', 'pending payments transactions webhooks', 'el pago se queda pendiente; payment transaction pending webhook'],
  ['odoo', ['owl', 'js'], 'Patched component loses its setup hook', 'Call super.setup inside the patch object',
    'patched component setup', 'patching components setups', 'al parchear el componente deja de funcionar; owl patch component setup super'],
  ['odoo', ['performance'], 'Computed stored field recomputes on every write', 'Narrow the depends to the exact path',
    'computed stored field recomputes', 'recomputing computed fields on writes', 'el campo calculado se recalcula siempre; computed stored field recompute depends'],
  ['odoo', ['mail'], 'Outgoing mail is stuck when the alias domain is empty', 'Set the alias domain on the company',
    'outgoing mail stuck alias', 'mails stuck aliases domains', 'los correos no salen; outgoing mail stuck mail.mail queue alias domain'],
  ['config', ['profile'], 'Local server runs on port 8070', 'The usual port is taken by another service',
    'local server port', 'which ports do local servers run on', 'en que puerto corre el servidor local; local server port http_port'],
];

// Notes written in the user's language, with English keywords: [tags, title, summary, keywords, asked in Spanish, asked in English]
const SPANISH = [
  [['stock'], 'Los lotes repetidos se rechazan al importar', 'El lote debe ser único por compañía y producto', ['duplicate lot', 'import', 'serial number', 'stock.lot'],
    'importar un lote repetido', 'importing duplicated lots'],
  [['account'], 'El redondeo del impuesto se hace por línea', 'Cambiar a redondeo global para que cuadre el total', ['tax rounding', 'price included', 'invoice total'],
    'impuestos con redondeos distintos', 'tax rounding does not match'],
  [['website'], 'Los estilos del bloque web no cambian sin regenerar los recursos', 'Borrar el adjunto del paquete tras editar el scss', ['snippet', 'scss', 'assets bundle'],
    'el bloque web no toma los estilos', 'website snippet assets not updated'],
  [['decisions'], 'Se decide heredar el albarán y no tocar el módulo base', 'Así las actualizaciones no pisan nuestros cambios', ['decision', 'inherit', 'stock.picking', 'override'],
    'por qué heredamos el albarán', 'decision to inherit stock.picking'],
  [['portal'], 'El cliente pide ver solo las facturas publicadas en el portal', 'Los borradores no deben aparecer', ['requirement', 'portal', 'posted invoices', 'draft'],
    'qué facturas se muestran en el portal', 'portal requirement draft invoices'],
  [['cron'], 'La acción planificada se desactiva tras varios fallos', 'Confirmar por lotes para no agotar el tiempo', ['scheduled action', 'timeout', 'ir.cron', 'batch commit'],
    'acciones planificadas desactivadas', 'scheduled actions timing out'],
];

/** Catalog row of an invented entry. */
function row(id, category, tags, title, summary, body, keywords) {
  const { tf, len } = termFrequencies({ title, tags, summary, keywords }, body);
  return { id, scope: 'project', type: 'gotcha', category, tags, odoo_versions: [], status: 'observed', title, summary, updated: '2026-12-01', path: `entries/${category}/${id}.md`, len, tf };
}

/** The lessons plus invented entries that share their vocabulary (same ones on every run). */
function corpus(size) {
  const nouns = ('invoice picking lot order field report view server module payment tax portal website cron mail component tour container database '
    + 'company calendar line product partner user access header asset token domain route rule pricelist journal account sequence attachment menu').split(' ');
  const verbs = ['fails', 'ignores', 'requires', 'resets', 'duplicates', 'hides', 'blocks', 'skips'];
  let seed = 7;
  const pick = (list) => { seed = (seed * 1103515245 + 12345) % 2147483648; return list[Math.floor((seed / 2147483648) * list.length)]; };
  const rows = LESSONS.map((l, i) => row(`L${i}`, l[0], l[1], l[2], l[3], '## Evidence\n- seen in a run'));
  while (rows.length < size) {
    const [a, b, c] = [pick(nouns), pick(nouns), pick(nouns)];
    rows.push(row(`N${rows.length}`, 'odoo', [pick(nouns)], `The ${a} ${pick(verbs)} the ${b} in the ${c}`, `Expected the ${a} to follow the ${b}; it ${pick(verbs)} the ${pick(nouns)}`, `- ${pick(nouns)} log`));
  }
  return rows;
}

/** Lessons not among the first 8 results (what "context" shows) when asked with the given column. */
function missed(rows, column) {
  const store = { kind: 'project', dir: '/x' };
  const indexes = new Map([[store, { rows }]]);
  return LESSONS.filter((l, i) => !search([store], l[column], { indexes }).results.slice(0, 8).some((r) => r.row.id === `L${i}`)).map((l) => l[column]);
}

test('search quality with 1,000 entries: same words, other word forms, and a Spanish task with English terms', () => {
  const rows = corpus(1000);
  assert.deepStrictEqual(missed(rows, 4), []);
  assert.deepStrictEqual(missed(rows, 5), []);
  assert.deepStrictEqual(missed(rows, 6), []);
});

test('a note in Spanish with English keywords is found from both languages among 1,000 entries', () => {
  const rows = [...SPANISH.map((n, i) => row(`S${i}`, 'odoo', n[0], n[1], n[2], '', n[3])), ...corpus(1000)];
  const store = { kind: 'project', dir: '/x' };
  const indexes = new Map([[store, { rows }]]);
  for (const column of [4, 5]) {
    const lost = SPANISH.filter((n, i) => !search([store], n[column], { indexes }).results.slice(0, 8).some((r) => r.row.id === `S${i}`)).map((n) => n[column]);
    assert.deepStrictEqual(lost, []);
  }
});

test('stem: word forms share a root; short words, numbers and different words stay apart', () => {
  for (const group of [['lot', 'lots'], ['import', 'imports', 'importing', 'imported'], ['validate', 'validates', 'validating', 'validation'], ['tax', 'taxes'],
    ['query', 'queries'], ['access', 'accesses'], ['invoice', 'invoices', 'invoicing'], ['stop', 'stopped', 'stopping'], ['module', 'modules']]) {
    assert.strictEqual(new Set(group.map(stem)).size, 1, `${group} -> ${group.map(stem)}`);
  }
  for (const w of ['mrp', 'xml', '8070', 'v17s', 'speed']) assert.strictEqual(stem(w), w);
  for (const [a, b] of [['invoice', 'inventory'], ['partner', 'part'], ['report', 'repair'], ['product', 'production'], ['mail', 'main']]) assert.notStrictEqual(stem(a), stem(b));
});
