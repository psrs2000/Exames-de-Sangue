/* Service worker do Analisador de Exames de Sangue.
 *
 * Existe para uma coisa só: abrir o app sem internet. A análise sempre foi
 * local — o que ainda dependia da rede era baixar a própria página e o pdf.js.
 *
 * O risco de um cache num programa que lê exame é servir uma versão velha
 * calada: uma correção de leitura sai, e o navegador continua mostrando a
 * versão com o bug. Por isso a regra aqui não é "cache primeiro":
 *
 *   - a PÁGINA vem da rede primeiro, sempre que há rede (com 4 segundos de
 *     paciência); o cache só entra quando a rede falha ou demora demais;
 *   - os ARQUIVOS FIXOS (pdf.js, ícones) saem do cache na hora, mas são
 *     rebaixados em segundo plano, então se curam sozinhos na visita seguinte,
 *     mesmo sem troca de versão aqui embaixo.
 *
 * Ao publicar uma versão nova do pdf.js ou dos ícones, troque VERSAO: isso
 * descarta o cache inteiro e obriga a baixar tudo de novo.
 */
const VERSAO = '2026-12-18';
const CACHE = 'exames-' + VERSAO;
const PACIENCIA = 4000;

/* O app inteiro cabe nesta lista: uma página, dois arquivos do pdf.js, os
   ícones e o manifesto. Sem isso, "instalado" seria só um atalho. */
const ESSENCIAIS = [
  './', './index.html', './manifest.webmanifest',
  './vendor/pdf.min.mjs', './vendor/pdf.worker.min.mjs',
  './icons/icone-192.png', './icons/icone-512.png',
  './icons/mascara-512.png', './icons/apple-touch-icon.png', './icons/icone.svg'
];

self.addEventListener('install', e => {
  e.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    /* cache:'reload' passa por cima do cache HTTP do navegador: senão a
       instalação guardaria justamente a cópia velha que queremos substituir */
    await cache.addAll(ESSENCIAIS.map(u => new Request(u, {cache: 'reload'})));
  })());
});

self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    for (const nome of await caches.keys())
      if (nome !== CACHE) await caches.delete(nome);
    await self.clients.claim();
  })());
});

const guardar = (cache, req, resp) => {
  /* respostas parciais (206) e erros não servem para nada guardados */
  if (resp && resp.ok && resp.status === 200) cache.put(req, resp.clone()).catch(() => {});
  return resp;
};

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  let url;
  try { url = new URL(req.url); } catch { return; }
  if (url.origin !== self.location.origin) return;

  /* A página: rede primeiro. Uma correção publicada hoje tem de chegar hoje. */
  if (req.mode === 'navigate'){
    e.respondWith((async () => {
      const cache = await caches.open(CACHE);
      /* 'no-cache' obriga a revalidar com o servidor em vez de aceitar a cópia
         do cache HTTP do navegador — que no GitHub Pages pode ter 10 minutos.
         Se nada mudou, volta um 304 e quase nada trafega. */
      const daRede = fetch(req.url, {cache:'no-cache', credentials:'same-origin'})
        .then(r => guardar(cache, req, r));
      daRede.catch(() => {});          /* o fracasso é tratado abaixo, não solto */
      try {
        return await Promise.race([
          daRede,
          new Promise((_, falhar) => setTimeout(() => falhar(new Error('demorou')), PACIENCIA))
        ]);
      } catch {
        return (await cache.match(req, {ignoreSearch: true}))
            || (await cache.match('./index.html'))
            || (await cache.match('./'))
            || new Response('Sem internet e sem cópia guardada desta página.',
                 {status: 503, headers: {'Content-Type': 'text/plain; charset=utf-8'}});
      }
    })());
    return;
  }

  /* Arquivos fixos: responde do cache na hora e rebaixa por trás. */
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const guardado = await cache.match(req);
    const daRede = fetch(req).then(r => guardar(cache, req, r));
    if (guardado){ daRede.catch(() => {}); return guardado; }
    try { return await daRede; }
    catch { return new Response('', {status: 504}); }
  })());
});

/* A página pede para a versão nova assumir sem esperar o fechamento das abas. */
self.addEventListener('message', e => {
  if (e.data === 'assumir-agora') self.skipWaiting();
});
