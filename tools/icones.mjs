/* Gera os ícones do app a partir de um desenho único.
 *
 *   npm run icones
 *
 * O desenho é uma gota de sangue com uma linha de tendência vazada nela: de
 * longe lê-se a gota, de perto aparece o gráfico. Tudo cabe na "zona segura"
 * dos ícones mascaráveis do Android (o círculo central de 80%), então o mesmo
 * desenho serve para o ícone comum, para o mascarável e para o iOS.
 */
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright';

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = path.join(raiz, 'icons');

/* A gota: ápice em y=96, barriga circular de raio 96 centrada em (256,296).
   Extremos a 160px do centro do quadrado — bem dentro dos 204,8 da zona segura. */
const GOTA = 'M256 92 C256 92 356 214 356 296 A100 100 0 0 1 156 296 C156 214 256 92 256 92 Z';
/* A linha mora na barriga da gota, onde ela é mais larga. */
const LINHA = '196,330 231,296 266,312 301,262 336,286';

const svg = ({raio = 0, fundo = true} = {}) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">
  <title>Analisador de Exames de Sangue</title>
  <defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0" stop-color="#c42a4d"/><stop offset="1" stop-color="#8b1028"/>
  </linearGradient></defs>
  ${fundo ? `<rect width="512" height="512" rx="${raio}" fill="url(#g)"/>` : ''}
  <path d="${GOTA}" fill="#ffffff"/>
  <polyline points="${LINHA}" fill="none" stroke="#a51a35" stroke-width="24"
    stroke-linecap="round" stroke-linejoin="round"/>
</svg>`;

/* O favicon vai embutido no index.html, então precisa ser curto: sem gradiente,
   sem título, uma cor chapada. */
const faviconSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><rect width="512" height="512" rx="96" fill="#a51a35"/><path d="${GOTA}" fill="#fff"/><polyline points="${LINHA}" fill="none" stroke="#a51a35" stroke-width="24" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

fs.mkdirSync(dir, {recursive: true});
fs.writeFileSync(path.join(dir, 'icone.svg'), svg({raio: 96}));
fs.writeFileSync(path.join(dir, 'icone-mascara.svg'), svg({raio: 0}));
fs.writeFileSync(path.join(dir, 'favicon.svg'), faviconSvg);

function exeDoSistema(){
  const base = process.env.PLAYWRIGHT_BROWSERS_PATH || '/opt/pw-browsers';
  if (!fs.existsSync(base)) return null;
  for (const d of fs.readdirSync(base).filter(d => /^chromium(_headless_shell)?-\d+$/.test(d))
                   .sort((a,b) => parseInt(b.split('-')[1]) - parseInt(a.split('-')[1])))
    for (const rel of ['chrome-linux64/chrome','chrome-linux/chrome','chrome-linux/headless_shell']){
      const exe = path.join(base, d, rel);
      if (fs.existsSync(exe)) return exe;
    }
  return null;
}
let nav;
try { nav = await chromium.launch(); }
catch (e){ const exe = exeDoSistema(); if (!exe) throw e; nav = await chromium.launch({executablePath: exe}); }

const pagina = await nav.newPage();
/* Os PNGs saem de um render de verdade do SVG: sem conversor, sem biblioteca,
   e o que o navegador mostra é exatamente o que vai para o arquivo. */
const render = async (nome, fonte, lado) => {
  await pagina.setViewportSize({width: lado, height: lado});
  await pagina.setContent(`<style>html,body{margin:0;background:transparent}
    svg{display:block;width:${lado}px;height:${lado}px}</style>` + fonte);
  await pagina.screenshot({path: path.join(dir, nome), omitBackground: true});
  console.log('  ' + nome + '  ' + lado + '×' + lado);
};
const comum = svg({raio: 96}), mascara = svg({raio: 0});
await render('icone-192.png',  comum,   192);
await render('icone-512.png',  comum,   512);
await render('mascara-512.png', mascara, 512);
await render('apple-touch-icon.png', mascara, 180);   /* o iOS arredonda sozinho */
await nav.close();
console.log('\nÍcones gerados em icons/.');
