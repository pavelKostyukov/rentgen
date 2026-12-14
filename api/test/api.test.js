'use strict'
const test = require('node:test')
const assert = require('node:assert')
const { normalizeTarget } = require('../lib/url')
const { isPrivate, safeGet } = require('../lib/net')
const x = require('../lib/extra')
const { slimPsi } = require('../lib/psi')
const { handler, _cache } = require('../index')

const PSI = {
  loadingExperience: { overall_category: 'SLOW', metrics: { LARGEST_CONTENTFUL_PAINT_MS: { percentile: 4100, category: 'SLOW' } } },
  lighthouseResult: { finalUrl: 'https://mysite.ru/', categories: { performance: { score: 0.4 } }, audits: {
    'largest-contentful-paint': { score: 0.2, scoreDisplayMode: 'numeric', displayValue: '5,1 с', numericValue: 5100, details: { big: 'x' } },
    'network-requests': { details: { items: [{ url: 'https://mc.yandex.ru/metrika/tag.js', transferSize: 1 }] } },
    'unused-javascript': { score: 0 }
  } }
}

test('адрес: принимает домены, отсекает мусор и внутренние адреса', () => {
  assert.equal(normalizeTarget('mysite.ru').url, 'https://mysite.ru/')
  assert.equal(normalizeTarget('мой-сайт.рф').host, 'xn----8sbzclmxk.xn--p1ai')
  assert.equal(normalizeTarget('localhost'), null)
  assert.equal(normalizeTarget('http://127.0.0.1'), null)
  assert.equal(normalizeTarget('https://a.ru:8080/'), null)
  assert.equal(normalizeTarget('https://user:p@a.ru/'), null)
})

test('внутренние адреса облака считаются закрытыми', () => {
  for (const ip of ['169.254.169.254', '10.0.0.1', '127.0.0.1', '192.168.1.1', '172.20.0.1', '::1', 'fd00::1', '::ffff:10.0.0.1']) assert.ok(isPrivate(ip), ip)
  for (const ip of ['77.88.55.88', '8.8.8.8', '2a02:6b8::2:242']) assert.ok(!isPrivate(ip), ip)
})

test('safeGet не идёт по редиректу во внутреннюю сеть', async () => {
  const fetchImpl = async () => ({ status: 302, headers: new Headers({ location: 'http://169.254.169.254/latest' }) })
  const check = async h => { if (h === '169.254.169.254') throw new Error('PRIVATE_HOST') }
  await assert.rejects(safeGet('https://mysite.ru/', { fetchImpl, check }), /PRIVATE_HOST/)
})

test('телефон, способ заявки, Метрика, превью', () => {
  assert.equal(x.checkPhone('<a href="tel:+79990000000">звоните</a>').st, 'ok')
  assert.equal(x.checkPhone('<p>+7 (999) 000-00-00</p>').st, 'warn')
  assert.equal(x.checkPhone('<p>пишите</p>').st, 'bad')
  assert.equal(x.checkLeadWay('<form action="/send"><input></form>').st, 'ok')
  assert.equal(x.checkLeadWay('<a href="https://wa.me/7999">WA</a>').value, 'WhatsApp')
  assert.equal(x.checkLeadWay('<div>ничего</div>').st, 'bad')
  assert.equal(x.checkAnalytics('<script src="https://mc.yandex.ru/metrika/tag.js">').st, 'ok')
  assert.equal(x.checkPreview('<meta property="og:title" content="Т"><meta property="og:image" content="/a.jpg">').st, 'ok')
  assert.equal(x.checkPreview('<meta property="og:title" content="Т">').st, 'warn')
})

test('152-ФЗ: политика и галочка согласия', () => {
  assert.equal(x.checkPolicy('<a href="/privacy">Политика конфиденциальности</a>').st, 'ok')
  assert.equal(x.checkPolicy('<a href="/about">О нас</a>').st, 'bad')
  assert.equal(x.checkConsent('<div>без форм</div>').st, 'na')
  assert.equal(x.checkConsent('<form><input type="tel" name="phone"><label><input type="checkbox"> Согласен на обработку персональных данных</label></form>').st, 'ok')
  assert.equal(x.checkConsent('<form><input type="tel" name="phone"><button>Отправить</button></form>').st, 'bad')
  assert.equal(x.checkConsent('<form><input type="tel"><p>Нажимая кнопку, вы даёте согласие на обработку данных</p></form>').st, 'ok')
})

test('карта сайта: из robots.txt и по умолчанию', async () => {
  const get = async u => u.endsWith('/robots.txt') ? { status: 200, text: 'Sitemap: https://mysite.ru/sm.xml' }
    : u.endsWith('/sm.xml') ? { status: 200, text: '<urlset></urlset>' } : { status: 404, text: '' }
  assert.equal((await x.checkSitemap('https://mysite.ru', get)).st, 'ok')
  const none = async () => ({ status: 404, text: '' })
  assert.equal((await x.checkSitemap('https://mysite.ru', none)).st, 'bad')
})

test('сертификат: срок и доверие', async () => {
  const ip = async () => {}
  // assertPublicHost внутри checkSsl ходит в DNS, поэтому проверяем через IP-адрес из публичной сети
  assert.equal((await x.checkSsl('8.8.8.8', async () => ({ days: 90, authorized: true }))).st, 'ok')
  assert.equal((await x.checkSsl('8.8.8.8', async () => ({ days: 20, authorized: true }))).st, 'warn')
  assert.equal((await x.checkSsl('8.8.8.8', async () => ({ days: 5, authorized: true }))).st, 'bad')
  assert.equal((await x.checkSsl('8.8.8.8', async () => ({ days: 90, authorized: false }))).st, 'bad')
  assert.equal((await x.checkSsl('8.8.8.8', async () => { throw new Error('ECONNREFUSED') })).value, 'нет')
  void ip
})

test('ответ Google урезается до нужного', () => {
  const s = slimPsi(PSI)
  assert.ok(!s.lighthouseResult.audits['unused-javascript'])
  assert.ok(!s.lighthouseResult.audits['largest-contentful-paint'].details)
  assert.deepEqual(s.lighthouseResult.audits['network-requests'].details.items, [{ url: 'https://mc.yandex.ru/metrika/tag.js' }])
  assert.equal(s.loadingExperience.metrics.LARGEST_CONTENTFUL_PAINT_MS.percentile, 4100)
})

const ev = (body, extra) => Object.assign({ httpMethod: 'POST', headers: { Origin: 'https://pavelkostyukov.github.io', 'Content-Type': 'application/json' }, body: JSON.stringify(body) }, extra)

test('функция: CORS, проверка, кэш и уведомление', async () => {
  _cache.clear()
  const sent = []
  let psiCalls = 0
  const deps = {
    fetchImpl: async u => { psiCalls++; assert.match(u, /runPagespeed/); return { ok: true, status: 200, json: async () => PSI } },
    extraChecks: async () => ({ phone: { st: 'bad' }, sitemap: { st: 'ok' } }),
    notify: async t => { sent.push(t) }
  }
  const pre = await handler({ httpMethod: 'OPTIONS', headers: { origin: 'https://pavelkostyukov.github.io' } }, {}, deps)
  assert.equal(pre.statusCode, 204)
  assert.equal(pre.headers['Access-Control-Allow-Origin'], 'https://pavelkostyukov.github.io')

  const r1 = await handler(ev({ url: 'mysite.ru' }), {}, deps)
  assert.equal(r1.statusCode, 200)
  const b1 = JSON.parse(r1.body)
  assert.equal(b1.extra.phone.st, 'bad')
  assert.ok(b1.psi.lighthouseResult.audits['largest-contentful-paint'])
  assert.equal(sent.length, 1)
  assert.match(sent[0], /mysite\.ru/)
  assert.match(sent[0], /phone/)

  await handler(ev({ url: 'https://mysite.ru' }), {}, deps)
  assert.equal(psiCalls, 1, 'второй раз берём из кэша')
  assert.equal(sent.length, 1, 'о повторе не пишем')

  const bad = await handler(ev({ url: 'localhost' }), {}, deps)
  assert.equal(bad.statusCode, 400)
  const b64 = await handler(ev(null, { body: Buffer.from(JSON.stringify({ url: 'x' })).toString('base64'), isBase64Encoded: true }), {}, deps)
  assert.equal(b64.statusCode, 400)
})

test('функция: ошибка Google уходит на сайт в понятном виде', async () => {
  _cache.clear()
  const deps = {
    fetchImpl: async () => ({ ok: false, status: 429, json: async () => ({ error: { message: 'Quota exceeded' } }) }),
    extraChecks: async () => ({}), notify: async () => {}
  }
  const r = await handler(ev({ url: 'other.ru' }), {}, deps)
  const b = JSON.parse(r.body)
  assert.equal(b.error.kind, 'api')
  assert.equal(b.error.status, 429)
})

test('функция: чужой сайт не получает разрешение CORS', async () => {
  const r = await handler({ httpMethod: 'OPTIONS', headers: { Origin: 'https://evil.example' } }, {})
  assert.notEqual(r.headers['Access-Control-Allow-Origin'], 'https://evil.example')
})
