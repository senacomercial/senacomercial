const CACHE = 'r14-app-v4';
const SHELL = [
  '/pages/retomada14/app',
  '/pages/retomada14/app/',
  '/pages/retomada14/app/index.html',
  '/pages/retomada14/app/app.css',
  '/pages/retomada14/app/app.js',
  '/pages/retomada14/app/manifest.webmanifest',
  '/pages/retomada14/app/icon-192.png',
  '/pages/retomada14/app/icon-512.png',
  '/pages/retomada14/app/instalar',
  '/pages/retomada14/app/instalar/index.html',
  '/pages/retomada14/quizz1/fontes/Lora.ttf',
  '/pages/retomada14/app/content/comum.json',
  '/pages/retomada14/app/content/biblioteca.json',
  '/pages/retomada14/app/content/retomada-14.json',
  '/pages/retomada14/app/content/baixo-impacto.json',
  '/pages/retomada14/app/content/arrancada-5.json',
  '/pages/retomada14/app/content/turbo-28.json',
  '/pages/retomada14/app/content/turbo-21.json',
  '/public/retomada14/exercicios/afundo_alternado.webp',
  '/public/retomada14/exercicios/agachamento_livre.webp',
  '/public/retomada14/exercicios/agachamento_parede.webp',
  '/public/retomada14/exercicios/agachamento_pausa.webp',
  '/public/retomada14/exercicios/agachamento_sumo.webp',
  '/public/retomada14/exercicios/along_costas.webp',
  '/public/retomada14/exercicios/along_peito.webp',
  '/public/retomada14/exercicios/along_posterior.webp',
  '/public/retomada14/exercicios/along_quadriceps.webp',
  '/public/retomada14/exercicios/avanco_curto_apoio.webp',
  '/public/retomada14/exercicios/avanco_estatico.webp',
  '/public/retomada14/exercicios/bom_dia_mochila.webp',
  '/public/retomada14/exercicios/circulos_ombro.webp',
  '/public/retomada14/exercicios/circulos_quadril.webp',
  '/public/retomada14/exercicios/desenvolvimento_mochila.webp',
  '/public/retomada14/exercicios/escalador_lento.webp',
  '/public/retomada14/exercicios/flexao_descida_lenta.webp',
  '/public/retomada14/exercicios/flexao_inclinada_alta.webp',
  '/public/retomada14/exercicios/flexao_inclinada_baixa.webp',
  '/public/retomada14/exercicios/flexao_joelhos.webp',
  '/public/retomada14/exercicios/flexao_parede.webp',
  '/public/retomada14/exercicios/inseto_morto.webp',
  '/public/retomada14/exercicios/marcha_bracos.webp',
  '/public/retomada14/exercicios/marcha_lugar.webp',
  '/public/retomada14/exercicios/mini_agachamento_apoio.webp',
  '/public/retomada14/exercicios/panturrilha.webp',
  '/public/retomada14/exercicios/perdigueiro.webp',
  '/public/retomada14/exercicios/ponte_gluteo.webp',
  '/public/retomada14/exercicios/ponte_unilateral.webp',
  '/public/retomada14/exercicios/prancha.webp',
  '/public/retomada14/exercicios/prancha_joelhos.webp',
  '/public/retomada14/exercicios/prancha_lateral_joelho.webp',
  '/public/retomada14/exercicios/prancha_parede.webp',
  '/public/retomada14/exercicios/prancha_toque_ombro.webp',
  '/public/retomada14/exercicios/remada_mochila.webp',
  '/public/retomada14/exercicios/respiracao.webp',
  '/public/retomada14/exercicios/sentar_levantar.webp',
  '/public/retomada14/exercicios/sentar_levantar_apoio.webp',
  '/public/retomada14/exercicios/sentar_levantar_lento.webp',
  '/public/retomada14/exercicios/step_jack.webp',
  '/public/retomada14/exercicios/superman.webp',
  '/public/retomada14/exercicios/toque_para_tras.webp'
];

self.addEventListener('install', function (event) {
  event.waitUntil(caches.open(CACHE).then(function (cache) {
    return Promise.all(SHELL.map(function (url) { return cache.add(url).catch(function () {}); }));
  }).then(function () { return self.skipWaiting(); }));
});

self.addEventListener('activate', function (event) {
  event.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (key) { return key !== CACHE; }).map(function (key) { return caches.delete(key); }));
  }).then(function () { return self.clients.claim(); }));
});

self.addEventListener('fetch', function (event) {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.indexOf('/api/') === 0) return;
  event.respondWith((async function () {
    const cache = await caches.open(CACHE);
    if (event.request.mode === 'navigate') {
      try {
        const fresh = await fetch(event.request);
        if (fresh && fresh.ok) cache.put(event.request, fresh.clone());
        return fresh;
      } catch (err) {
        return (await cache.match(event.request))
          || (await cache.match('/pages/retomada14/app/index.html'))
          || (await cache.match('/pages/retomada14/app'));
      }
    }
    const hit = await cache.match(event.request);
    if (hit) return hit;
    const fresh = await fetch(event.request);
    if (fresh && fresh.ok) cache.put(event.request, fresh.clone());
    return fresh;
  })());
});
