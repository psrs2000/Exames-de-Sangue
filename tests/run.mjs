/* Suíte de regressão do Analisador de Exames de Sangue.
 *
 *   npm install && npm test
 *
 * Roda o app de verdade num Chromium headless e confere o comportamento contra
 * fixtures fixos. Nenhum dado pessoal: os laudos são sintéticos e a série longa
 * foi de-identificada (datas deslocadas, perfil substituído, valores perturbados).
 */
import {chromium} from 'playwright';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import os from 'node:os';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fixtures = path.join(raiz, 'tests', 'fixtures');
const PORTA = 8121;

/* --- servidor: o app na raiz; /vendor vem da pasta versionada e, se ela faltar,
       do node_modules (assim a suíte roda mesmo sem "npm run vendor") --- */
const MIME = {'.html':'text/html; charset=utf-8', '.mjs':'text/javascript', '.js':'text/javascript',
              '.json':'application/json', '.pdf':'application/pdf', '.png':'image/png',
              '.svg':'image/svg+xml', '.webmanifest':'application/manifest+json'};
/* Com isto a suíte consegue "publicar uma versão nova" do service worker no meio
   do teste: basta um byte diferente para o navegador instalar outro worker. */
let sufixoSw = '';
const servidor = http.createServer((req, res) => {
  const url = decodeURIComponent(req.url.split('?')[0]);
  if (url === '/sw.js' && sufixoSw){
    res.writeHead(200, {'Content-Type':'text/javascript', 'Cache-Control':'no-store'});
    return res.end(fs.readFileSync(path.join(raiz, 'sw.js'), 'utf8') + sufixoSw);
  }
  let alvo = path.join(raiz, url === '/' ? 'index.html' : url);
  if (url.startsWith('/vendor/') && !fs.existsSync(alvo))
    alvo = path.join(raiz, 'node_modules', 'pdfjs-dist', 'build', url.slice(8));
  if (!alvo.startsWith(raiz) || !fs.existsSync(alvo) || fs.statSync(alvo).isDirectory()){
    res.writeHead(404); return res.end('não encontrado');
  }
  /* no-store: sem isto o cache HTTP do Chromium pode responder no lugar do
     service worker, e um teste de modo offline passaria sem ele ter feito nada */
  res.writeHead(200, {'Content-Type': MIME[path.extname(alvo)] || 'application/octet-stream',
                      'Cache-Control': 'no-store'});
  fs.createReadStream(alvo).pipe(res);
});

/* Desligar a rede com context.setOffline() NÃO alcança o service worker: ele
   continua buscando no servidor, e o teste passaria achando que leu do cache.
   A única forma honesta de testar o modo offline é derrubar o servidor. */
const derrubarServidor = () => new Promise(r => {
  servidor.closeAllConnections && servidor.closeAllConnections();
  servidor.close(() => r());
});
const levantarServidor = () => new Promise(r => servidor.listen(PORTA, r));

/* --- asserções --- */
let passou = 0; const falhas = [];
function ok(condicao, titulo, detalhe){
  if (condicao){ passou++; console.log('  \x1b[32m✓\x1b[0m ' + titulo); }
  else { falhas.push(titulo + (detalhe ? ` — ${detalhe}` : '')); console.log('  \x1b[31m✗\x1b[0m ' + titulo + (detalhe ? `\n      ${detalhe}` : '')); }
}
const igual = (obtido, esperado, titulo) =>
  ok(JSON.stringify(obtido) === JSON.stringify(esperado), titulo, `esperado ${JSON.stringify(esperado)}, obtido ${JSON.stringify(obtido)}`);
const perto = (obtido, esperado, tol, titulo) =>
  ok(Math.abs(obtido - esperado) <= tol, titulo, `esperado ${esperado} ±${tol}, obtido ${obtido}`);

/* --- utilidades de página --- */
async function novaPagina(ctx, erros){
  const p = await ctx.newPage();
  p.on('pageerror', e => erros.push('pageerror: ' + e.message));
  /* o navegador pede ícones por conta própria; a falta deles não quebra nada
     e não deve derrubar a suíte — qualquer outro erro de console, sim */
  const soIcone = t => /favicon\.ico|apple-touch-icon/.test(t);
  p.on('console', m => { if (m.type() === 'error' && !soIcone(m.text())) erros.push('console: ' + m.text()); });
  await p.addInitScript(() => {
    window.PDFJS_SOURCES = [{lib:'/vendor/pdf.min.mjs', worker:'/vendor/pdf.worker.min.mjs'}];
  });
  await p.goto(`http://localhost:${PORTA}/index.html`);
  return p;
}
const lerPdf = async (p, arquivo) => {
  await p.setInputFiles('#file', path.join(fixtures, arquivo));
  await p.waitForSelector('#card-values:not(.hidden)', {timeout:60000});
  await p.waitForFunction(() => !!document.querySelector('#coleta').value, null, {timeout:60000});
  return p.evaluate(() => ({
    data: document.querySelector('#coleta').value,
    valores: {...window.EXAMES.state.values},
    perfil: {sexo: document.querySelector('#sex').value, idade: +document.querySelector('#age').value},
    labRefs: {...window.EXAMES.state.labRefs}
  }));
};
const importar = async (p, arquivo) => {
  await p.click('#btn-hist-importar2');
  await p.setInputFiles('#file-hist', path.join(fixtures, arquivo));
  await p.waitForSelector('#hist-status .alert');
};
const abrirColeta = async (p, pos) => {
  await p.locator('.hist-item').nth(pos).locator('button.btn').click();
  await p.waitForSelector('#card-report:not(.hidden)');
};
const textoDoCard = async (p, titulo) => {
  const c = p.locator('#card-report .card').filter({hasText: titulo});
  /* textContent (e não innerText) para enxergar também os blocos recolhidos */
  return await c.count() ? (await c.first().textContent()).replace(/\s+/g, ' ') : '';
};

/* ====================== execução ====================== */
/* Um erro de sintaxe no <script type="module"> não derruba a página: ela só nunca
   reage, e a suíte morria num timeout de 60s sem dizer por quê. Checar antes custa
   milissegundos e aponta a linha. */
{
  const mod = fs.readFileSync(path.join(raiz, 'index.html'), 'utf8')
    .match(/<script type="module">([\s\S]*?)<\/script>/);
  if (!mod){ console.error('index.html: não achei o <script type="module">'); process.exit(2); }
  const tmp = path.join(os.tmpdir(), `exames-sintaxe-${process.pid}.mjs`);
  fs.writeFileSync(tmp, mod[1]);
  const r = spawnSync(process.execPath, ['--check', tmp], {encoding:'utf8'});
  fs.unlinkSync(tmp);
  if (r.status !== 0){
    console.error('\x1b[31mindex.html não compila:\x1b[0m\n' + (r.stderr || '').split('\n').slice(0,6).join('\n'));
    process.exit(2);
  }
}
if (!fs.existsSync(path.join(raiz, 'node_modules', 'pdfjs-dist'))){
  console.error('Faltam dependências de teste. Rode: npm install');
  process.exit(2);
}
servidor.listen(PORTA);

/* O contêiner costuma trazer um Chromium pronto, mas a build nem sempre é a
   que esta versão do Playwright espera, e aí ele pede para baixar outro. Em
   vez disso, a suíte procura o que já está instalado. */
function chromiumInstalado(){
  const base = process.env.PLAYWRIGHT_BROWSERS_PATH || '/opt/pw-browsers';
  if (!fs.existsSync(base)) return null;
  const dirs = fs.readdirSync(base)
    .filter(d => /^chromium(_headless_shell)?-\d+$/.test(d))
    .sort((a,b) => parseInt(b.split('-')[1]) - parseInt(a.split('-')[1]));
  for (const d of dirs)
    for (const rel of ['chrome-linux64/chrome','chrome-linux/chrome','chrome-linux/headless_shell']){
      const exe = path.join(base, d, rel);
      if (fs.existsSync(exe)) return exe;
    }
  return null;
}

async function abrirNavegador(){
  try { return await chromium.launch(); }
  catch (e){
    const exe = chromiumInstalado();
    if (!exe) throw e;
    console.log(`\x1b[2m(usando o Chromium do sistema: ${exe})\x1b[0m`);
    return chromium.launch({executablePath: exe});
  }
}
const navegador = await abrirNavegador();
const erros = [];

try {
  /* ---------- 1. leitura de PDF: formato em blocos ---------- */
  console.log('\n\x1b[1mLaudo sintético em blocos (armadilhas conhecidas do formato)\x1b[0m');
  {
    const ctx = await navegador.newContext();
    const p = await novaPagina(ctx, erros);
    const r = await lerPdf(p, 'laudo-blocos.pdf');
    igual(r.data, '2026-05-22', 'data da coleta vem do laudo, não da impressão');
    ok(Object.keys(r.valores).length >= 22, 'ao menos 22 exames extraídos', `extraiu ${Object.keys(r.valores).length}`);
    igual(r.valores.hba1c, 6, 'HbA1c lê 6,0 e não o "1" de "(A1C)"');
    igual(r.valores.glicose, 118, 'rodapé "Resultado impresso" não rouba o RESULTADO seguinte');
    igual(r.valores.neutrofilos_pct, 62, 'percentual do diferencial não pega o valor absoluto');
    perto(r.valores.hemacias, 4.98, 0.001, 'hemácias convertidas de /mm³ para milhões/mm³');
    igual(r.valores.potassio, 6.2, 'potássio lido');
    igual(r.labRefs.ldl, undefined, 'meta de LDL não é trocada pela faixa pediátrica do laudo');
    igual(r.labRefs.apo_b, undefined, 'meta de ApoB não é trocada pela faixa populacional do laudo');
    igual(r.labRefs.tsh, [0.48, 5.6], 'TSH usa a faixa de adultos, não a pediátrica');
    igual(r.labRefs.vitamina_d, undefined, 'faixas ambíguas de vitamina D não são adotadas');
    igual(r.labRefs.tgp, [null, 58], 'faixa de TGP escolhida pelo sexo lido no laudo');
    igual(r.perfil, {sexo:'M', idade:45}, 'sexo e idade vêm do cabeçalho do laudo');

    await p.click('#btn-analyze');
    await p.waitForSelector('#card-report:not(.hidden)');
    const resumo = await textoDoCard(p, 'Resultado da análise');
    ok(/pedem atenção rápida/.test(resumo), 'potássio 6,2 dispara o aviso de valor crítico');
    const padroes = await textoDoCard(p, 'Padrões encontrados');
    ok(/pré-diabetes/i.test(padroes), 'padrão de pré-diabetes reconhecido');
    ok(/hipotireoidismo subclínico/i.test(padroes), 'TSH alto com T4 livre normal = subclínico');
    await ctx.close();
  }

  /* ---------- 2. leitura de PDF: formato em tabela (outro laboratório) ---------- */
  console.log('\n\x1b[1mLaudo sintético em tabela (leiaute diferente, para não viciar o leitor)\x1b[0m');
  {
    const ctx = await navegador.newContext();
    const p = await novaPagina(ctx, erros);
    const r = await lerPdf(p, 'laudo-tabela.pdf');
    igual(r.data, '2026-03-14', 'data da coleta em laudo sem marcação de bloco');
    ok(Object.keys(r.valores).length >= 22, 'ao menos 22 exames extraídos do formato em tabela',
       `extraiu ${Object.keys(r.valores).length}`);
    igual(r.valores.vcm, 72.4, 'abreviação pontuada "V.C.M." é reconhecida');
    igual(r.valores.rdw, 17.8, 'abreviação pontuada "R.D.W." é reconhecida');
    igual(r.valores.hemacias, 4.5, '"Eritrócitos" é sinônimo de hemácias');
    igual(r.labRefs.hemoglobina, [12, 15.5], 'faixa do laboratório lida da coluna de referência');
    igual(r.valores.sat_transferrina, 8, 'saturação de transferrina extraída');
    await ctx.close();
  }

  /* ---------- 2b. laudo com resultados em marcador e tabela de coletas anteriores ---------- */
  console.log('\n\x1b[1mLaudo com resultados em marcador, notas e tabela de resultados anteriores\x1b[0m');
  {
    const ctx = await navegador.newContext();
    const p = await novaPagina(ctx, erros);
    const r = await lerPdf(p, 'laudo-bullets.pdf');
    igual(r.data, '2024-08-14', 'data da coleta');
    igual(r.valores.hdl, 32, 'resultado marcado com hífen não é confundido com nota de rodapé');
    igual(r.valores.ldl, 161, 'LDL vem do resultado, não da tabela de coletas anteriores');
    igual(r.valores.nao_hdl, 203, 'não-HDL vem do resultado, não da tabela de anteriores');
    igual(r.valores.vldl, 42, 'VLDL vem do resultado, não da tabela de anteriores');
    igual(r.valores.triglicerideos, 256, '"com jejum de 12 horas" não vira resultado de triglicerídeos');
    igual(r.labRefs.ldl, undefined, 'meta pediátrica de LDL não é adotada para adulto');
    igual(r.labRefs.triglicerideos, undefined, 'duas metas de triglicerídeos (com e sem jejum) = ambíguo, usa a geral');
    igual(r.labRefs.hdl, [40, null], 'faixa de HDL do laudo é adotada');
    igual(await p.locator('#values .alert.warn').count(), 0, 'laudo coerente não dispara falso alarme');
    await ctx.close();
  }

  /* ---------- 2b-bis. faixa numa coluna à direita, em corpo menor ---------- */
  console.log('\n\x1b[1mLaudo com a referência em coluna à direita\x1b[0m');
  {
    const ctx = await navegador.newContext();
    const p = await novaPagina(ctx, erros);
    const r = await lerPdf(p, 'laudo-colunas.pdf');
    /* A coluna de referência é impressa em corpo menor, e a linha de base dela
       fica alguns décimos acima da do resultado. Com tolerância fixa, cada
       faixa virava uma linha só dela ANTES do exame — e ia parar no exame
       seguinte: as hemácias ficavam com a faixa da hemoglobina, a hemoglobina
       com a do hematócrito, e assim por diante, ao longo do hemograma todo. */
    igual(r.labRefs.hemacias,    [3.8, 5.2], 'faixa da coluna à direita fica com o exame certo (hemácias)');
    igual(r.labRefs.hemoglobina, [12, 16],   'hemoglobina não herda a faixa do hematócrito');
    igual(r.labRefs.hematocrito, [35, 47],   'hematócrito não herda a faixa do VCM');
    igual(r.labRefs.vcm,         [80, 100],  'VCM não herda a faixa do HCM');
    igual(r.labRefs.hcm,         [26, 34],   'HCM não herda a faixa do CHCM');
    igual(r.labRefs.chcm,        [32, 36],   'CHCM recebe a última faixa do bloco');
    /* O cobre não está na base do app: a linha dele não casa com sinônimo
       nenhum e por isso não interrompia o bloco do zinco, que herdava a faixa
       do cobre (76 a 152) por ela vir marcada com o sexo. */
    igual(r.labRefs.zinco, [46, 150], 'zinco não herda a faixa do exame seguinte, que o app desconhece');
    await ctx.close();
  }

  /* ---------- 2c. coagulação e imunologia ---------- */
  console.log('\n\x1b[1mLaudo de coagulação e imunologia (mesmo exame impresso em três escalas)\x1b[0m');
  {
    const ctx = await navegador.newContext();
    const p = await novaPagina(ctx, erros);
    const r = await lerPdf(p, 'laudo-coagulacao.pdf');
    igual(r.data, '2025-03-05', 'data da coleta');

    /* O bloco da protrombina sai em segundos, em % e em INR ao mesmo tempo.
       Ler o número errado trocaria 12,5 s por 98%: o app fica só com INR e
       atividade, e ignora o tempo em segundos de propósito. */
    igual(r.valores.inr, 1.05, 'INR lido do bloco da protrombina');
    igual(r.valores.tap_atividade, 98, 'atividade de protrombina lida em %');
    ok(!('tap' in r.valores), 'tempo de protrombina em segundos não vira exame nenhum');

    /* Valor sob o cabeçalho, sem a palavra "resultado" na linha. */
    igual(r.valores.ttpa, 41.3, 'TTPA vem da linha abaixo do cabeçalho, pela unidade');
    ok(r.valores.ttpa !== 1.31, 'a "Relação (R)" logo abaixo não sobrescreve o TTPA');
    igual(r.labRefs.ttpa, [25, 35], 'faixa do laboratório para o TTPA');

    igual(r.valores.fibrinogenio, 460, 'fibrinogênio convertido de g/L sem ruído de ponto flutuante');

    igual(r.valores.fator_reumatoide, 28.4, 'fator reumatoide');
    igual(r.valores.igg, 1840, 'IgG');
    igual(r.valores.iga, 210, 'IgA');
    igual(r.valores.igm, 96, 'IgM');
    igual(r.valores.ige, 340, 'IgE total não é confundida com as outras imunoglobulinas');
    igual(r.valores.c3, 72, 'complemento C3');
    igual(r.valores.c4, 8, 'complemento C4');
    igual(r.valores.anti_tpo, 212, 'anti-TPO, que fica no grupo da tireoide');

    const grupos = await p.evaluate(() => {
      const ids = Object.keys(window.EXAMES.state.values);
      return [...new Set(ids.map(i => window.EXAMES.byId[i].cat))];
    });
    ok(grupos.includes('coagulacao'), 'grupo Coagulação em uso');
    ok(grupos.includes('imunologia'), 'grupo Imunologia em uso');
    await ctx.close();
  }

  /* ---------- 2c-bis. prosa do laudo não é resultado ----------
     Laudos trazem parágrafos que CITAM exames. O leitor achava o nome, pegava
     o primeiro número plausível da frase e registrava como resultado da
     pessoa: o triglicerídeo saía 800 de uma recomendação sobre pacientes com
     mais de 800. Aqui estão as cinco frases reais que causaram isso, e as
     linhas de resultado vizinhas que têm de continuar valendo. */
  console.log('\n\x1b[1mParágrafo que cita exame não vira resultado\x1b[0m');
  {
    const ctx = await navegador.newContext();
    const p = await novaPagina(ctx, erros);
    const r = await p.evaluate(() => {
      const ler = linhas => {
        const {found} = window.EXAMES.extractFromLines(linhas.map(raw=>({raw})), 'F');
        return Object.fromEntries(Object.entries(found).map(([k,x]) => [k, x.value]));
      };
      return {
        tg:   ler(['Para pacientes com Triglicerídeos > 800 mg/dL recomenda-se utilizar as metas de Não-HDL Colesterol ao']),
        pcr:  ler(['Importante: Considerando que a Ferritina aumenta > 5 vezes em pacientes com Proteína C Reativa (PCR) > 80 mg/L do que naqueles com PCR < 10 mg/L, estudos']),
        ferro:ler(['correção da ferritina com PCR > 5 mg/L e Alfa-1 Glicoproteína (A1G) > 1 g/L (100 mg/dL) aumentou a prevalência de Deficiência de Ferro (DF) em 3% a 7%, mesmo em países']),
        alb:  ler(['com uma baixa carga de infecção, como nos Estados Unidos, e uma correção de regressão diferente usando PCR e albumina aumentada a prevalência de DF de 7% para 24%']),
        ft4:  ler(['IM Analyzer, Protocolo FT4 - 10995348_EN Rev. 06, 2020-11.']),
        /* e os resultados de verdade, que não podem ser vítimas da guarda */
        bons: ler([
          'Dosagem de Triglicerídeos ........: 116 mg/dL',
          'Taxa de Filtração Glomerular Estimada p/ 1,73 m²(eTFG): 75,3 mL/min',
          'PLAQUETAS: 275,0 milhares/mm3 140 a 400 milhares/mm3',
          'Insulinemia de Jejum (Basal): 6,1 mcUI/mL',
          'T4 (Tiroxina) Livre .........: 1,06 ng/dL',
          'Transaminase Glutâmico-Pirúvica (TGP/ALT): 14 U/L'
        ]),
        /* a ureia não pode vir do nitrogênio ureico, que é outra grandeza */
        bun: ler(['UREIA', 'Nitrogênio Ureico (BUN)..: 14,0 mg/dL', 'Ureia....................: 30,0 mg/dL'])
      };
    });
    igual(r.tg.triglicerideos ?? null, null, 'recomendação sobre "Triglicerídeos > 800" não vira resultado');
    igual(r.pcr.pcr ?? null, null, 'parágrafo sobre PCR e ferritina não vira PCR');
    igual(r.ferro.ferro ?? null, null, 'parágrafo sobre deficiência de ferro não vira ferro sérico');
    igual(r.alb.albumina ?? null, null, 'parágrafo sobre correção por albumina não vira albumina');
    igual(r.ft4.t4_livre ?? null, null, 'código de protocolo "FT4 - 10995348 Rev. 06" não vira T4 livre');

    igual(r.bons.triglicerideos, 116, 'o triglicerídeo de verdade continua sendo lido');
    perto(r.bons.tfg, 75.3, 0.01, 'TFG: candidata com unidade que não casa ainda é alcançada');
    igual(r.bons.plaquetas, 275000, 'plaquetas em "milhares/mm3" são convertidas');
    perto(r.bons.insulina, 6.1, 0.01, '"Insulinemia de Jejum" é insulina');
    perto(r.bons.t4_livre, 1.06, 0.001, '"T4 (Tiroxina) Livre": parêntese no meio do nome');
    igual(r.bons.tgp, 14, 'linha de resultado com três palavras próprias continua valendo');
    igual(r.bun.ureia, 30, 'ureia vem da ureia, não do nitrogênio ureico (BUN)');
    await ctx.close();
  }

  /* ---------- 2c-quater. hormônios do eixo reprodutivo ----------
     Em mulher não existe faixa única: o laboratório imprime cinco ou seis, por
     fase do ciclo. Classificar por uma delas às cegas erraria em silêncio, que
     é o pior tipo de erro. O app registra o valor, acompanha a série e informa
     que a leitura depende da fase — e para homem, que não tem ciclo, classifica. */
  console.log('\n\x1b[1mHormônios: faixa que depende da fase do ciclo\x1b[0m');
  {
    const ctx = await navegador.newContext();
    const p = await novaPagina(ctx, erros);
    const r = await p.evaluate(() => {
      const bloco = [
        'FSH (Hormônio Folículo Estimulante) .......: 3,47 mUI/mL',
        'V.R.: Homens ........: 1,5 a 14,0 mIU/mL',
        'Mulheres:',
        'Fase folicular ...: 3,4 a 10,0 mIU/mL  -  Meio do ciclo ..: 5,7 a 20,0 mIU/mL',
        'Fase Lutea........: 1,9 a 10,0 mIU/mL  -  Contraceptivo ..: 0,1 a 4,9 mIU/mL',
        'Menopausa.........: 41 a 124,0 mIU/mL  -  Pre-puberdade ..: 0,5 a 3,7 mIU/mL',
        'Dosagem de Estradiol (E2)................: 133,3 pg/mL',
        'Dosagem de Progesterona .......: 7,58 ng/mL',
        'Dosagem de Prolactina ...........: 8,30 ng/mL',
        'DHEA - Deidroepiandrosterona .....: 1,40 ng/mL',
        'Dosagem de Androstenediona-D4-A ......: 1,1 ng/mL',
        'T4 (Tiroxina)Total ........: 6,80 mcg/dL',
        'Anticorpos Anti-Tireoglobulina (AAT) .......: 1,30 UI/mL'
      ].map(raw => ({raw}));
      const F = window.EXAMES.extractFromLines(bloco, 'F');
      const M = window.EXAMES.extractFromLines(bloco, 'M');
      const v = Object.fromEntries(Object.entries(F.found).map(([k,x]) => [k, x.value]));
      const cl = (id, sex) => window.EXAMES.classify(window.EXAMES.byId[id], v[id], {sex, age:42}).status;
      return {v, faixaLabF: F.labRefs.fsh ?? null, faixaLabM: M.labRefs.fsh ?? null,
              fshF: cl('fsh','F'), fshM: cl('fsh','M'),
              estradiolF: cl('estradiol','F'), progF: cl('progesterona','F'),
              prolactinaF: cl('prolactina','F')};
    });
    perto(r.v.fsh, 3.47, 0.001, 'FSH lido');
    perto(r.v.estradiol, 133.3, 0.01, 'estradiol lido');
    perto(r.v.progesterona, 7.58, 0.001, 'progesterona lida (fora da faixa masculina, e isso é normal)');
    perto(r.v.prolactina, 8.3, 0.001, 'prolactina lida');
    perto(r.v.dhea, 1.4, 0.001, 'DHEA lido');
    perto(r.v.androstenediona, 1.1, 0.001, 'androstenediona lida');
    perto(r.v.t4_total, 6.8, 0.001, 'T4 total lido, sem virar T4 livre');
    perto(r.v.anti_tg, 1.3, 0.001, 'anti-tireoglobulina lida, sem virar anti-TPO');

    /* o ponto clínico da mudança */
    igual(r.fshF, 'info', 'em mulher, FSH fica informativo: a faixa depende da fase');
    igual(r.estradiolF, 'info', 'em mulher, estradiol fica informativo');
    igual(r.progF, 'info', 'em mulher, progesterona fica informativa');
    igual(r.fshM, 'normal', 'em homem, que não tem ciclo, o FSH é classificado');
    igual(r.prolactinaF, 'normal', 'prolactina tem faixa fixa e continua classificada');
    igual(r.faixaLabF, null, 'faixa por fase do ciclo não é adotada como a faixa da pessoa');
    igual(r.faixaLabM, [1.5,14], 'a linha "Homens: 1,5 a 14,0" vale para homem');
    await ctx.close();
  }

  /* ---------- 2c-sexies. exames irmãos ----------
     Um laudo traz "GLICOSE POST PRANDIAL" e "GLICOSE (BASAL)" no mesmo arquivo.
     O nome curto casava primeiro e o valor do parente virava o do exame
     principal. Cadastrar o parente resolve sozinho, porque o índice de
     sinônimos casa sempre o MAIS LONGO. Os três casos abaixo vieram de um
     documento de histórico conferido contra os PDFs originais. */
  console.log('\n\x1b[1mExames irmãos: pós-prandial, calcitriol, insulina basal\x1b[0m');
  {
    const ctx = await navegador.newContext();
    const p = await novaPagina(ctx, erros);
    const r = await p.evaluate(() => {
      const ler = ls => {
        const {found} = window.EXAMES.extractFromLines(ls.map(raw=>({raw})), 'F');
        return Object.fromEntries(Object.entries(found).map(([k,x]) => [k, x.value]));
      };
      return {
        glic: ler(['GLICOSE POST PRANDIAL                 108  mg/dL',
                   'GLICOSE (BASAL)                        93  mg/dL']),
        ins:  ler(['INSULINA PÓS PRANDIAL               51.17  mUI/mL',
                   'INSULINA BASAL                       9.63  µUI/mL']),
        vitd: ler(['1,25(OH) VITAMINA D (CALCITRIOL)     93,0  pg/mL',
                   '25,0H VITAMINA D (CALCIDIOL)         38.9  ng/mL']),
        /* "0.104" é um décimo, não cento e quatro: separador de milhar
           nunca começa com zero */
        razao: ler(['RELAÇAO INSULINA/GLICOSE            0.104  %']),
        /* e o milhar de verdade continua funcionando */
        milhar: ler(['Plaquetas: 205.000 /mm3', 'Global de leucócitos: 6.240 /mm3'])
      };
    });
    igual(r.glic.glicose, 93, 'glicemia de jejum não vem da pós-prandial');
    igual(r.glic.glicose_pos, 108, 'a pós-prandial é registrada como ela mesma');
    perto(r.ins.insulina, 9.63, 0.001, 'insulina basal não vem da pós-prandial');
    perto(r.ins.insulina_pos, 51.17, 0.001, 'insulina pós-prandial registrada à parte');
    perto(r.vitd.vitamina_d, 38.9, 0.01, 'vitamina D é o calcidiol, não o calcitriol');
    perto(r.vitd.calcitriol, 93, 0.01, 'calcitriol registrado como ele mesmo');
    igual(r.razao.glicose ?? null, null, '"Relação insulina/glicose" não vira glicose');
    perto(r.razao.relacao_insulina_glicose, 0.104, 0.0001, '0.104 é um décimo, não 104');
    igual(r.milhar.plaquetas, 205000, 'separador de milhar de verdade continua valendo');
    igual(r.milhar.leucocitos, 6240, 'leucócitos 6.240 continuam seis mil');
    await ctx.close();
  }

  /* ---------- 2c-quinquies. urina não é sangue, e BUN não é ureia ---------- */
  console.log('\n\x1b[1mCobre, vitamina C, BUN — e o que não é sangue\x1b[0m');
  {
    const ctx = await navegador.newContext();
    const p = await novaPagina(ctx, erros);
    const r = await p.evaluate(() => {
      const ler = ls => {
        const {found} = window.EXAMES.extractFromLines(ls.map(raw=>({raw})), 'F');
        return Object.fromEntries(Object.entries(found).map(([k,x]) => [k, x.value]));
      };
      const v = ler([
        'Dosagem de Cobre Sérico ...........: 125,9 mcg/dL',
        'Dosagem de Vitamina C (Ácido Ascórbico) ...: 9,9 mg/L',
        'Nitrogênio Ureico (BUN)..: 14,0 mg/dL',
        'Ureia....................: 30,0 mg/dL',
        /* urina usa os mesmos nomes em outra escala: não pode virar exame de sangue */
        'Albumina urinária................: 4,30 μg/mL',
        'Creatinina urinária..............: 261,2 mg/dL'
      ]);
      const coerente = window.EXAMES.checarCoerencia({ureia:30, bun:14}, {sex:'F',age:42});
      const trocado  = window.EXAMES.checarCoerencia({ureia:14, bun:14}, {sex:'F',age:42});
      const naoEnt = window.EXAMES.linhasNaoAproveitadas(
        [{raw:'Albumina urinária................: 4,30 μg/mL'},
         {raw:'Limite Inferior de Quantificação (LIQ): 6,6 UI/mL'},
         {raw:'Otimo : < 130 mg/dL'}], {});
      return {v, coerente: coerente.length, trocado: trocado.map(x=>x.msg), naoEnt: naoEnt.length};
    });
    perto(r.v.cobre, 125.9, 0.01, 'cobre sérico lido');
    perto(r.v.vitamina_c, 9.9, 0.01, 'vitamina C lida');
    perto(r.v.bun, 14, 0.01, 'nitrogênio ureico lido como ele mesmo');
    igual(r.v.ureia, 30, 'ureia continua sendo a ureia');
    igual(r.v.albumina ?? null, null, 'albumina URINÁRIA não vira albumina do sangue');
    igual(r.v.creatinina ?? null, null, 'creatinina urinária não vira creatinina do sangue');
    igual(r.coerente, 0, 'ureia 30 com BUN 14 fecha a conta (×2,14) e não gera aviso');
    ok(r.trocado.some(m => /nitrogênio ureico/i.test(m)),
       'ureia igual ao BUN é sinalizada como incoerente', r.trocado.join(' | '));
    igual(r.naoEnt, 0, 'urina, limite de quantificação e meta de lipídio não entram na lista');
    await ctx.close();
  }

  /* ---------- 2c-ter. o leitor aponta onde ele mesmo falhou ----------
     Conferir quarenta e cinco valores é não usar o app. Mas o leitor sabe
     dizer quais linhas TINHAM forma de resultado e não viraram valor. A lista
     só serve se for curta e verdadeira: rodapé, carimbo, faixa de referência
     e parágrafo não podem entrar, senão vira ruído e ninguém lê. */
  console.log('\n\x1b[1mLinhas que pareciam resultado e não foram entendidas\x1b[0m');
  {
    const ctx = await navegador.newContext();
    const p = await novaPagina(ctx, erros);
    const r = await p.evaluate(() => {
      const linhas = [
        /* reconhecidas: não podem ser apontadas */
        'Dosagem de Triglicerídeos ........: 116 mg/dL',
        'Dosagem de Colesterol Total...: 190 mg/dL',
        /* exames que o app não conhece: é exatamente o que deve aparecer */
        'Hepatite B - Anticorpos Anti-HBs ....: 1,9 mUI/mL',
        'Dosagem de Selênio Sérico .......: 95,0 mcg/L',
        'Dosagem de Manganês ......: 1,2 mcg/L',
        /* ruído que não pode entrar na lista */
        'Assinatura digital avançada: 280754FF27',
        'V.R.: 11,0 a 306,8 ng/mL',
        'Pré-Diabetes .....................................: 100 a 125 mg/dL',
        'Liberado eletronicamente por Dr. Fulano - CRF-ES 3049.',
        'Material : Plasma (Heparina)',
        'Para pacientes com Triglicerídeos > 800 mg/dL recomenda-se utilizar as metas de Não-HDL Colesterol ao',
        /* o mesmo exame repetido em várias páginas conta uma vez */
        'Dosagem de Selênio Sérico .......: 95,0 mcg/L'
      ].map(raw => ({raw}));
      const {found} = window.EXAMES.extractFromLines(linhas, 'F');
      const ne = window.EXAMES.linhasNaoAproveitadas(linhas, found);
      return {rotulos: ne.map(x => x.rotulo), lidos: Object.keys(found).length};
    });
    igual(r.lidos, 2, 'os dois exames conhecidos foram lidos');
    igual(r.rotulos.length, 3, 'aponta só as três linhas de exame desconhecido', r.rotulos.join(' | '));
    ok(r.rotulos.some(x => /Selênio/i.test(x)), 'aponta o selênio, que o app não conhece');
    ok(r.rotulos.some(x => /Anti-HBs/i.test(x)), 'aponta o anti-HBs');
    ok(!r.rotulos.some(x => /Assinatura|Liberado|Material|Pré-Diabetes|V\.R/i.test(x)),
       'não aponta carimbo, rodapé nem faixa de referência', r.rotulos.join(' | '));
    ok(!r.rotulos.some(x => /pacientes/i.test(x)), 'não aponta parágrafo explicativo');

    /* nos laudos sintéticos que a suíte já usa, a lista tem de ser enxuta */
    const p2 = await novaPagina(ctx, erros);
    await lerPdf(p2, 'laudo-blocos.pdf');
    const n = await p2.evaluate(() => (window.EXAMES.state.naoEntendidas || []).length);
    ok(n <= 2, 'não inunda um laudo já bem lido', `apontou ${n}`);
    await ctx.close();
  }

  /* ---------- 2d. texto por fora: arquivo .txt e texto colado ----------
     Medido em 24 laudos reais, o texto extraído por fora empata com o leitor
     interno. As duas portas existem como saída quando um laudo resiste ao
     leitor, e precisam chegar ao MESMO resultado que o PDF chegaria. */
  console.log('\n\x1b[1mLaudo em texto: arquivo .txt e texto colado\x1b[0m');
  {
    const ctx = await navegador.newContext();
    const p = await novaPagina(ctx, erros);
    const esperado = {glicose:95, hemoglobina:12.6, plaquetas:275000, tsh:2.4, hdl:51};

    await p.setInputFiles('#file', path.join(fixtures, 'laudo-texto.txt'));
    await p.waitForSelector('#card-values:not(.hidden)', {timeout:30000});
    const viaArquivo = await p.evaluate(() => ({
      data: document.querySelector('#coleta').value,
      sexo: document.querySelector('#sex').value,
      idade: +document.querySelector('#age').value,
      valores: {...window.EXAMES.state.values},
      faixas: {...window.EXAMES.state.labRefs}
    }));
    igual(viaArquivo.data, '2025-03-05', 'arquivo .txt: data da coleta');
    igual(viaArquivo.sexo, 'F', 'arquivo .txt: sexo do cabeçalho');
    igual(viaArquivo.idade, 40, 'arquivo .txt: idade calculada do nascimento');
    for (const [id,v] of Object.entries(esperado))
      igual(viaArquivo.valores[id], v, `arquivo .txt: ${id}`);
    igual(viaArquivo.faixas.hemoglobina, [12,16], 'arquivo .txt: faixa do laboratório na coluna à direita');

    /* a mesma coisa colada na caixa tem de dar exatamente o mesmo */
    const texto = fs.readFileSync(path.join(fixtures, 'laudo-texto.txt'), 'utf8');
    const p2 = await novaPagina(ctx, erros);
    await p2.click('#btn-colar');
    await p2.fill('#texto-colado', texto);
    await p2.click('#btn-ler-colado');
    await p2.waitForSelector('#card-values:not(.hidden)', {timeout:30000});
    const viaColagem = await p2.evaluate(() => ({
      data: document.querySelector('#coleta').value,
      valores: {...window.EXAMES.state.values},
      faixas: {...window.EXAMES.state.labRefs}
    }));
    igual(viaColagem.data, viaArquivo.data, 'texto colado: mesma data do arquivo');
    igual(viaColagem.valores, viaArquivo.valores, 'texto colado: mesmos valores do arquivo');
    igual(viaColagem.faixas, viaArquivo.faixas, 'texto colado: mesmas faixas do arquivo');

    /* colar nada não pode abrir análise nenhuma */
    const p3 = await novaPagina(ctx, erros);
    await p3.click('#btn-colar');
    await p3.click('#btn-ler-colado');
    ok(await p3.locator('#card-values').isHidden(), 'colar vazio não abre a conferência');
    await ctx.close();
  }

  /* ---------- 2d. bilirrubina indireta ----------
     As três frações são uma soma fechada, e é a indireta que separa Gilbert e
     hemólise de colestase. Muito laudo traz só total e direta: aí ela tem de sair
     da subtração, senão a leitura perde justamente a fração que conta a história. */
  console.log('\n\x1b[1mBilirrubina: as três frações\x1b[0m');
  {
    const ctx = await navegador.newContext();
    const cabeca = ['LABORATÓRIO DE TESTE', 'Nascimento/Sexo: 02/04/1984 / F',
                    'Data da coleta: 05/03/2025', ''].join('\n');
    const colar = async linhas => {
      const p = await novaPagina(ctx, erros);
      await p.click('#btn-colar');
      await p.fill('#texto-colado', cabeca + linhas.join('\n'));
      await p.click('#btn-ler-colado');
      await p.waitForSelector('#card-values:not(.hidden)', {timeout:30000});
      return p;
    };

    const p1 = await colar(['Bilirrubina total: 1,10 mg/dL',
                            'Bilirrubina direta: 0,20 mg/dL',
                            'Bilirrubina indireta: 0,90 mg/dL']);
    const lidas = await p1.evaluate(() => ({...window.EXAMES.state.values}));
    igual(lidas.bilirrubina_indireta, 0.9, 'bilirrubina indireta é lida do laudo');
    igual(lidas.bilirrubina_direta, 0.2, 'e não é confundida com a direta');
    const inc1 = await p1.evaluate(() =>
      window.EXAMES.checarCoerencia({...window.EXAMES.state.values}, {sex:'F', age:41}).map(a => a.msg));
    igual(inc1, [], 'três frações que fecham não geram aviso');

    /* só total e direta: a indireta sai da subtração e vira resultado */
    const p2 = await colar(['Bilirrubina total: 1,10 mg/dL', 'Bilirrubina direta: 0,20 mg/dL']);
    await p2.click('#btn-analyze');
    await p2.waitForSelector('#card-report:not(.hidden)');
    const rel = await textoDoCard(p2, 'Resultados');
    ok(/Bilirrubina indireta/.test(rel), 'laudo sem a indireta: ela é calculada e aparece');
    ok(/Bilirrubina indireta[^0-9]*0,90/.test(rel.replace(/\s+/g,' ')),
       'e vale total menos direta', rel.replace(/\s+/g,' ').match(/Bilirrubina indireta.{0,40}/)?.[0]);
    const gravado = await p2.evaluate(() => window.EXAMES.analyze({scroll:false}).vals.bilirrubina_indireta);
    ok(Math.abs(gravado - 0.9) < 1e-9,
       'o valor calculado entra nos resultados, então forma série no histórico', String(gravado));

    /* frações que não fecham: isso é erro de leitura ou de digitação, e tem de doer */
    const p3 = await colar(['Bilirrubina total: 1,10 mg/dL',
                            'Bilirrubina direta: 0,20 mg/dL',
                            'Bilirrubina indireta: 0,50 mg/dL']);
    const inc3 = await p3.evaluate(() =>
      window.EXAMES.checarCoerencia({...window.EXAMES.state.values}, {sex:'F', age:41}).map(a => a.msg));
    ok(inc3.some(m => /somam 0,70.*total é 1,10/.test(m)),
       'frações que não somam a total viram incoerência', JSON.stringify(inc3));

    /* laudo com bilirrubina baixa: 0,1 + 0,2 = 0,3 arredonda, e não pode acusar */
    const p4 = await colar(['Bilirrubina total: 0,30 mg/dL',
                            'Bilirrubina direta: 0,10 mg/dL',
                            'Bilirrubina indireta: 0,20 mg/dL']);
    const inc4 = await p4.evaluate(() =>
      window.EXAMES.checarCoerencia({...window.EXAMES.state.values}, {sex:'F', age:41}).map(a => a.msg));
    igual(inc4, [], 'valores pequenos não disparam a regra por arredondamento');

    /* DHT entra sem faixa embutida: imunoensaio e espectrometria não são
       intercambiáveis e o resultado sai ora em pg/mL ora em ng/dL. Então ela é
       lida, guardada e acompanhada, mas só recebe veredito com a faixa do laudo. */
    const p5 = await colar(['DHT Dihidrotestosterona: 466,0 pg/mL']);
    igual(await p5.evaluate(() => window.EXAMES.state.values.dht), 466,
       'DHT é reconhecida pelo nome que os laudos usam');
    const semFaixa = await p5.evaluate(() =>
      window.EXAMES.classify(window.EXAMES.byId.dht, 466, {sex:'F', age:41}).status);
    igual(semFaixa, 'info', 'sem faixa do laudo, a DHT é informada sem veredito');
    const comFaixa = await p5.evaluate(() =>
      window.EXAMES.classify(window.EXAMES.byId.dht, 466, {sex:'F', age:41, labRefs:{dht:[24,368]}}).status);
    igual(comFaixa, 'alto', 'com a faixa do próprio laboratório, ela é julgada');
    const emNgDl = await colar(['DHT: 46,6 ng/dL']);
    igual(await emNgDl.evaluate(() => window.EXAMES.state.values.dht), 466,
       'resultado em ng/dL é convertido para pg/mL (fator 10)');
    await ctx.close();
  }

  /* ---------- 3. casos clínicos sintéticos ---------- */
  console.log('\n\x1b[1mCasos clínicos sintéticos (perfis que o autor do app não tem)\x1b[0m');
  for (const arquivo of fs.readdirSync(path.join(fixtures, 'casos')).sort()){
    const caso = JSON.parse(fs.readFileSync(path.join(fixtures, 'casos', arquivo), 'utf8'));
    const ctx = await navegador.newContext();
    const p = await novaPagina(ctx, erros);
    await importar(p, path.join('casos', arquivo));
    await abrirColeta(p, 0);
    const padroes = await textoDoCard(p, 'Padrões encontrados');
    const sugestoes = await textoDoCard(p, 'O que não foi medido');
    const resumo = await textoDoCard(p, 'Resultado da análise');
    console.log(`  \x1b[2m${caso.descricao}\x1b[0m`);
    for (const t of caso.espera.padroes || [])
      ok(padroes.includes(t), `  ${arquivo}: padrão "${t}"`);
    for (const t of caso.espera.semPadroes || [])
      ok(!padroes.includes(t), `  ${arquivo}: NÃO dispara "${t}"`);
    /* cálculo alterado tem que cair dentro do grupo dos exames que o originaram,
       no card dos resultados fora da faixa — e não numa seção solta no fim. */
    for (const [rot, grupo] of caso.espera.calculosNoGrupo || []){
      const achou = await p.evaluate(([rot, grupo]) => {
        const card = [...document.querySelectorAll('#card-report .card')]
          .find(c => /fora da referência/.test(c.querySelector('h2')?.textContent || ''));
        if (!card) return '(sem card)';
        for (const c of card.querySelectorAll('.conta')){
          if (!c.textContent.includes(rot)) continue;
          let n = c.previousElementSibling;
          while (n && !n.matches('h3.grp')) n = n.previousElementSibling;
          return n ? n.textContent.trim() : '(sem grupo)';
        }
        return '(ausente)';
      }, [rot, grupo]);
      ok(achou.includes(grupo), `  ${arquivo}: "${rot}" aparece no grupo "${grupo}"`, `achou: ${achou}`);
    }
    for (const t of caso.espera.sugestoes || [])
      ok(sugestoes.toLowerCase().includes(t.toLowerCase()), `  ${arquivo}: sugere exame com "${t}"`);
    if (caso.espera.criticos)
      ok(/pedem atenção rápida/.test(resumo), `  ${arquivo}: aviso de valor crítico`);
    if (caso.espera.incoerencias){
      const avisos = await p.locator('#values .alert.warn li').allTextContents();
      ok(avisos.length >= caso.espera.incoerencias, `  ${arquivo}: laudo incoerente é sinalizado`,
         `avisos: ${avisos.length}`);
      ok(/Hemácias/.test(await p.locator('#values .alert.warn').innerText()),
         `  ${arquivo}: aponta o valor com mais chance de estar errado`);
      ok(await p.locator('.vrow.suspeito').count() > 0, `  ${arquivo}: campos suspeitos ficam marcados`);
    }
    await ctx.close();
  }

  /* ---------- 4. série longa: evolução e leitura longitudinal ---------- */
  console.log('\n\x1b[1mSérie longa de-identificada (11 coletas em 2,7 anos)\x1b[0m');
  {
    const ctx = await navegador.newContext();
    const p = await novaPagina(ctx, erros);
    await importar(p, 'serie-longa.json');
    igual(await p.locator('.hist-item').count(), 11, '11 coletas importadas');
    await abrirColeta(p, 0);

    const evo = await textoDoCard(p, 'Evolução —');
    ok(/coleta de 06\/09\/2024/.test(evo), 'título traz a coleta aberta');
    ok(/comparam com a coleta anterior, 25\/04\/2024/.test(evo), 'subtítulo traz a coleta de comparação');
    ok(/11 coletas desde 30\/12\/2021/.test(evo), 'subtítulo separa a série inteira da comparação');
    const linhas = await p.locator('table.evo tbody tr:not(.cat)').count();
    ok(linhas >= 50, 'evolução lista todos os exames do laudo', `listou ${linhas}`);
    ok(/PSA total/.test(evo.slice(evo.indexOf('Variação'), evo.indexOf('Variação') + 300)),
       'exame que segue alterado aparece no topo mesmo variando pouco');

    /* Agrupar por sistema não pode desfazer a ordem por relevância: os grupos saem
       na ordem da primeira aparição, então o grupo do exame mais relevante vem
       primeiro. E agrupar não pode duplicar nem sumir com linha nenhuma. */
    const grupos = await p.locator('table.evo tbody tr.cat').allTextContents();
    ok(grupos.length >= 5, 'evolução vem agrupada por sistema', `${grupos.length} grupo(s)`);
    ok(/Próstata/.test(grupos[0]), 'o grupo do exame mais relevante vem primeiro', `primeiro: ${grupos[0]}`);
    const nomes = await p.locator('table.evo tbody tr:not(.cat) td:first-child').allTextContents();
    igual(nomes.length, new Set(nomes.map(t => t.trim())).size, 'agrupar não duplica exame');

    const gNormais = await p.locator('details.normais h3.grp').allTextContents();
    ok(gNormais.length >= 5, 'os resultados dentro da referência também vêm agrupados',
       `${gNormais.length} grupo(s)`);

    const serie = await textoDoCard(p, 'Leitura da série');
    /* A contagem para na janela: 11 coletas seguidas fora viram 5, que é o
       horizonte em que "persistente" ainda fala do presente. Mas a corrida
       inteira continua dita em seguida, senão trocaríamos ruído por amnésia:
       esta hemoglobina está parada hoje e veio de 9,3 há quase três anos. */
    ok(/Hemoglobina — abaixo da referência em 5 coleta\(s\) seguida\(s\)/.test(serie),
       'persistência é contada dentro da janela das últimas coletas');
    ok(/são 11 coletas seguidas desde 30\/12\/2021.*em melhora no conjunto/.test(serie),
       'a corrida inteira é dita depois, com a direção do conjunto');
    ok(/Paratormônio \(PTH\) — subiu e voltou a cair/.test(serie), 'reversão reconhecida (pico e recuo)');
    ok(/PSA total — subindo/.test(serie) && /duplicação/.test(serie), 'tendência linear com tempo de duplicação');
    ok(/Paratormônio \(PTH\) — subiu e voltou a cair/.test(serie), 'reversão preservada nos exames sentinela');
    ok(/Por que acompanhar/.test(serie), 'tendência sentinela explica por que acompanhar');
    ok(!/Basófilos/.test(serie), 'percentual do diferencial não vira tendência');
    ok(/respondem a\s+hábito, tratamento ou varia/.test(serie), 'tendências de estilo de vida ficam em bloco separado');
    ok(/troca de método|mudou a faixa de referência/.test(serie), 'aviso de troca de método presente');
    /* a série de referência é limpa: nenhuma das 11 coletas pode disparar incoerência */
    const sujeira = await p.evaluate(() => {
      const h = window.EXAMES.state.historico;
      return h.map(reg => {
        const v = {}; for (const [id,i] of Object.entries(reg.valores)) v[id] = i.v;
        return {data: reg.data, n: window.EXAMES.checarCoerencia(v, {sex:reg.perfil.sexo, age:reg.perfil.idade}).length};
      }).filter(x => x.n > 0);
    });
    igual(sujeira, [], 'as 11 coletas da série de referência são internamente coerentes');

    /* a ordem das seções é decisão de leitura, não acidente */
    const ordem = await p.locator('#card-report > .card > h2, #card-report > details > summary')
      .evaluateAll(ns => ns.map(n => n.textContent.trim().split(' ')[0] + ' ' + (n.textContent.trim().split(' ')[1] || '')));
    igual(ordem.slice(0, 7).map(t => t.replace(/[0-9]/g, '#')),
      ['# Resultado', '📈 Evolução', '📊 Resultados', '🔹 #', '🔎 Padrões', '🔭 Leitura', '🔬 O'],
      'ordem das seções do relatório');
    ok(!ordem.some(t => /🧮/.test(t)), 'os cálculos não formam mais uma seção à parte');

    /* Cada cálculo é uma leitura dos exames do próprio grupo, então mora lá dentro.
       Alterado acompanha os resultados fora da faixa; o resto acompanha os normais. */
    const grupoDoCalculo = await p.evaluate(() => {
      const achar = rot => {
        for (const c of document.querySelectorAll('#card-report .conta')){
          if (!c.textContent.includes(rot)) continue;
          let n = c.previousElementSibling;
          while (n && !n.matches('h3.grp')) n = n.previousElementSibling;
          return n ? n.textContent.trim() : '(sem grupo)';
        }
        return '(ausente)';
      };
      return {castelli: achar('Castelli'), ureia: achar('ureia/creatinina'), deritis: achar('De Ritis')};
    });
    ok(/Metabolismo/.test(grupoDoCalculo.castelli), 'Castelli fica no grupo do metabolismo',
       grupoDoCalculo.castelli);
    ok(/renal/i.test(grupoDoCalculo.ureia), 'relação ureia/creatinina fica no grupo dos rins',
       grupoDoCalculo.ureia);
    ok(/hep/i.test(grupoDoCalculo.deritis), 'De Ritis fica no grupo do fígado', grupoDoCalculo.deritis);

    /* o que vira exame (TFG, LDL de Friedewald…) aparece UMA vez, como resultado */
    const repetidos = await p.evaluate(() =>
      [...document.querySelectorAll('#card-report .conta')].filter(c =>
        /TFG estimada|LDL estimado|HOMA-IR \(calculado\)|não-HDL \(calculado\)/.test(c.textContent)).length);
    igual(repetidos, 0, 'cálculo que virou exame não é repetido como cálculo');
    const recolhiveis = await p.locator('details.recolhivel').evaluateAll(ns =>
      ns.map(n => ({titulo: n.querySelector('summary').textContent.trim().split('\n')[0].trim(), aberto: n.open})));
    igual(recolhiveis.map(r => r.aberto), [false, false], 'persistentes e tendências começam recolhidos');
    ok(recolhiveis.length === 2 && /Achados persistentes/.test(recolhiveis[0].titulo) && /Tendências/.test(recolhiveis[1].titulo),
       'os dois blocos recolhíveis são achados persistentes e tendências',
       JSON.stringify(recolhiveis.map(r => r.titulo)));

    /* valores calculados precisam ser gravados, senão nunca formam série */
    await p.click('#btn-salvar');
    await p.waitForTimeout(500);
    const calculados = await p.evaluate(() => {
      const h = window.EXAMES.state.historico;
      const ultimo = h[h.length-1];
      return Object.entries(ultimo.valores).filter(([,v]) => v.origem === 'calculado').map(([k]) => k);
    });
    ok(calculados.length > 0, 'valores calculados entram no histórico', `calculados: ${calculados.join(', ') || 'nenhum'}`);
    await ctx.close();
  }

  /* ---------- 4b. formas da tendência numa série curta e controlada ---------- */
  console.log('\n\x1b[1mSérie sintética: degrau limpo, exame estável e exame ruidoso\x1b[0m');
  {
    const ctx = await navegador.newContext();
    const p = await novaPagina(ctx, erros);
    await importar(p, 'serie-degrau.json');
    await abrirColeta(p, 0);
    const serie = await textoDoCard(p, 'Leitura da série');
    ok(/Hemoglobina — mudou de patamar/.test(serie), 'degrau limpo é reconhecido como mudança de patamar');
    ok(!/PSA total —/.test(serie), 'exame estável não vira tendência');
    ok(!/Basófilos/.test(serie), 'exame ruidoso não vira tendência');
    ok(/Hemoglobina — abaixo da referência em 5 coleta\(s\) seguida\(s\), em melhora/.test(serie),
       'persistência em melhora mesmo com a tendência em degrau');
    await ctx.close();
  }

  /* ---------- 4b. achado persistente fala do presente ----------
     Um exame que ficou fora da faixa em 2021 e nunca mais foi pedido não é um
     achado persistente de hoje — e aparecia ao lado dos atuais como se fosse.
     A persistência passa a ser contada só nas últimas coletas. */
  console.log('\n\x1b[1mJanela dos achados persistentes\x1b[0m');
  {
    const ctx = await navegador.newContext();
    const p = await novaPagina(ctx, erros);
    await importar(p, 'serie-janela.json');
    await abrirColeta(p, 0);                     /* a coleta mais recente */
    const serie = await textoDoCard(p, 'Leitura da série');
    ok(/Hemoglobina — abaixo da referência em 4 coleta\(s\) seguida\(s\)/.test(serie),
       'persistência das últimas coletas aparece');
    ok(!/Ferritina/.test(serie),
       'ferritina baixa em 2021, não medida desde então, não é achado de hoje');

    /* Tirá-la dos achados de hoje não pode tirá-la do histórico: é o outro lado
       do mesmo relato. Ela tem de estar na tabela de evolução, com a última
       medida, a data dela e a situação que tinha na época. */
    const evo = await textoDoCard(p, 'Evolução —');
    ok(/Ferritina/.test(evo), 'exame não medido nesta coleta continua na tabela de evolução');
    ok(/Ferritina\s*estava fora da faixa/.test(evo),
       'e diz que a última medida estava fora da faixa');
    ok(/última em 15\/01\/2022/.test(evo), 'com a data da última vez em que foi medido');
    ok(/mais 2 que você já mediu antes e não constam desta coleta/.test(evo),
       'a legenda da tabela conta quantos exames entraram por essa porta');
    const ordemEvo = await p.locator('table.evo').first()
      .locator('tbody tr:not(.cat) td:first-child').allTextContents();
    ok(/^Ferritina\b/.test(ordemEvo[ordemEvo.length-1].trim()),
       'o que não foi medido hoje fica no fim, não no meio dos resultados de hoje',
       ordemEvo[ordemEvo.length-1]);

    /* O colesterol também não foi medido hoje, mas a última medida estava dentro da
       faixa: consta do histórico, na lista ao pé da tabela, sem roubar a linha de
       quem tem resultado de hoje. */
    ok(!/Colesterol total/.test(await p.locator('table.evo tbody').first().textContent()),
       'exame com última medida normal não ocupa linha na tabela principal');
    const guardados = await p.locator('details.guardados').textContent();
    ok(/Colesterol total/.test(guardados) && /última em 15\/01\/2022/.test(guardados),
       'ele consta da lista guardada, com a última medida e a data');
    ok(!(await p.locator('details.guardados').evaluate(n => n.open)),
       'essa lista começa fechada');

    /* e abrindo a coleta antiga, quando ela ERA o presente, o achado existe */
    await abrirColeta(p, 4);
    const antiga = await textoDoCard(p, 'Leitura da série');
    ok(/Ferritina — abaixo da referência em 3 coleta\(s\) seguida\(s\)/.test(antiga),
       'na época, a ferritina era sim um achado persistente');
    await ctx.close();
  }

  /* ---------- 5. cada coleta enxerga só até a sua data ---------- */
  console.log('\n\x1b[1mEscolha da coleta\x1b[0m');
  {
    const ctx = await navegador.newContext();
    const p = await novaPagina(ctx, erros);
    await importar(p, 'serie-longa.json');
    ok(!(await p.locator('#card-report').isVisible()), 'importar não abre análise nenhuma sozinho');
    await abrirColeta(p, 5);
    const evo = await textoDoCard(p, 'Evolução —');
    ok(/6 coletas desde/.test(evo), 'coleta do meio enxerga apenas as anteriores a ela');
    await abrirColeta(p, 10);
    ok((await textoDoCard(p, 'Evolução —')) === '', 'coleta mais antiga não tem evolução');
    await ctx.close();
  }

  /* ---------- 5a. cabeçalho do laudo: sexo e idade ----------
     Quatro laboratórios, quatro jeitos de escrever a mesma coisa. Sexo e idade
     escolhem a faixa de referência, e o formulário tem padrão (feminino, 40):
     não ler vira resultado errado em silêncio. A última entrada é a armadilha
     que importa — uma NOTA do laudo que fala em "sexo feminino" e não pode
     definir o paciente. */
  console.log('\n\x1b[1mCabeçalho: sexo e idade em formatos de laboratórios diferentes\x1b[0m');
  {
    const ctx = await navegador.newContext();
    const p = await novaPagina(ctx, erros);
    const casos = [
      ['rótulo colado',        ['Sexo: Masculino'],                                    '2024-01-10', {sexo:'M'}],
      ['Idade/Sexo',           ['Código : 1190 Idade/Sexo : 40 anos / Feminino'],      '2024-12-04', {sexo:'F', idade:40}],
      ['Nascimento/Sexo com letra', ['Nascimento/Sexo: 02/04/1984 / F'],               '2013-11-13', {sexo:'F', idade:29}],
      ['Nascime/Sexo por extenso',  ['Nascime/Sexo: 02/07/1984 / Feminino'],           '2016-08-26', {sexo:'F', idade:32}],
      ['ano de nascimento com 2 dígitos', ['Data Nasc.: 02/04/84 Sexo: Feminino'],     '2015-01-15', {sexo:'F', idade:30}],
      ['só idade, sem sexo',   ['Categoria : SO SAUDE 1254111 Idade : 27 anos'],       '2011-10-04', {idade:27}],
      ['nota do laudo não é perfil',
       ['Os resultados dos itens do hemograma variam de acordo com sexo,',
        'idades inferiores a 21 anos para o sexo feminino.'],                          '2020-12-18', {}]
    ];
    const obtido = await p.evaluate(cs => cs.map(([,linhas,data]) =>
      window.EXAMES.extrairPerfil(linhas.map(raw => ({raw})), data)), casos);
    casos.forEach(([titulo,,,esperado], i) => {
      igual(obtido[i].sexo ?? null, esperado.sexo ?? null, `sexo — ${titulo}`);
      if (esperado.idade != null) igual(obtido[i].idade, esperado.idade, `idade — ${titulo}`);
      else if (titulo.includes('nota')) igual(obtido[i].idade ?? null, null, `idade — ${titulo}`);
    });
    await ctx.close();
  }

  /* ---------- 5a-quater. faixa do laboratório escrita com hífen ----------
     Um laboratório põe a faixa entre parênteses, na linha do método, sem
     nenhuma palavra que a anuncie: "( 8 ng/mL - 252 ng/mL )". O hífen sozinho
     seria perigoso — data, registro do farmacêutico e página de citação também
     têm hífen entre números —, então a unidade tem de aparecer nos DOIS lados. */
  console.log('\n\x1b[1mFaixa do laboratório escrita com hífen\x1b[0m');
  {
    const ctx = await navegador.newContext();
    const p = await novaPagina(ctx, erros);
    const r = await p.evaluate(() => {
      const f = linha => window.EXAMES.labRangeFrom([linha], 'F');
      return {
        ferritina: f('imunoensaio enzimatico (crpg) ( 8 ng/ml - 252 ng/ml )'),
        t4:        f('quimioluminescencia automatica ( 0.79 ng/dl - 1.86 ng/dl )'),
        b12:       f('eletroquimioluminescencia ( 180 pg/ml - 914 pg/ml )'),
        registro:  f('liberado com senha eletronica por : dr. fulano / crfes-3049'),
        citacao:   f('int. jnl. lab. hem. 2015, 37, 287-303.'),
        data:      f('exame sangue 04-10-11 material sangue'),
        semUnidade:f('resultado ( 8 - 252 )')
      };
    });
    igual(r.ferritina, [8,252], 'faixa com hífen e unidade repetida');
    igual(r.t4, [0.79,1.86], 'faixa com hífen e decimais com ponto');
    igual(r.b12, [180,914], 'faixa com hífen em pg/mL');
    igual(r.registro, null, 'registro profissional (CRFES-3049) não é faixa');
    igual(r.citacao, null, 'páginas de citação (287-303) não são faixa');
    igual(r.data, null, 'data com hífen (04-10-11) não é faixa');
    igual(r.semUnidade, null, 'sem unidade dos dois lados, o hífen não vale');
    await ctx.close();
  }

  /* ---------- 5a-ter. duas colunas numéricas encostadas ----------
     O hemograma deste laboratório imprime percentual e absoluto lado a lado.
     Como a unidade aceita dígitos (precisa, para "10^6/uL"), ela engolia o
     número seguinte e sobrava o resto do decimal como se fosse o resultado. */
  console.log('\n\x1b[1mColunas numéricas vizinhas no hemograma\x1b[0m');
  {
    const ctx = await navegador.newContext();
    const p = await novaPagina(ctx, erros);
    const r = await p.evaluate(() => {
      const linhas = [
        'Leucócitos (WBC) 7,27 milhares/mm3 5,0 a 10,0 milhares/mm3',
        'Neutrófilos Bastonetes 3,00 0,22 0 a 3 % (Até 830/mm3)',
        'Neutrófilos Segmentados 50,60 3,68 35 a 75 % (1.520 a 4.980/mm3)',
        'Eosinófilos 3,00 0,22 0 a 3 % (30 a 400/mm3)',
        'Basófilos 0,40 0,03 0 a 1 % (Até 80/mm3)',
        'Linfócitos típicos 36,30 2,64 20 a 50 % (900 a 3.400/mm3)',
        'Monócitos 6,70 0,49 2 a 10 % (240 a 680/mm3)',
        'Hemácias (RBC) 4,550 milhões/mm3 4,0 a 5,2 milhões/mm3',
        /* linha de tabela de faixas não pode virar resultado de exame pendente */
        'COLESTEROL NAO-HDL',
        'Adultos (> 20 anos)| > 40 mg/dL | > 40 mg/dL | Desejável |'
      ].map(raw => ({raw}));
      const {found} = window.EXAMES.extractFromLines(linhas, 'F');
      const v = Object.fromEntries(Object.entries(found).map(([k,x]) => [k, x.value]));
      const dif = ['neutrofilos_bast','neutrofilos_pct','eosinofilos_pct','basofilos_pct',
                   'linfocitos_pct','monocitos_pct'];
      /* a unidade AINDA precisa poder começar com dígito, em laudo separado
         para não esbarrar nas hemácias já lidas acima */
      const outro = window.EXAMES.extractFromLines([{raw:'Hemacias 4,50 10^6/uL'}], 'F').found;
      return {v, soma: +dif.reduce((t,k) => t + (v[k]||0), 0).toFixed(1),
              hemaciasUnidadeComDigito: outro.hemacias && outro.hemacias.value};
    });
    igual(r.v.neutrofilos_pct, 50.6, 'percentual vem da primeira coluna, não do resto do decimal');
    igual(r.v.linfocitos_pct, 36.3, 'linfócitos típicos lidos do percentual');
    igual(r.v.monocitos_pct, 6.7, 'monócitos lidos do percentual');
    igual(r.v.basofilos_pct, 0.4, 'basófilos lidos do percentual');
    igual(r.soma, 100, 'o diferencial fecha em 100%');
    igual(r.hemaciasUnidadeComDigito, 4.5, 'unidade que começa com dígito (10^6/uL) continua valendo');
    igual(r.v.nao_hdl ?? null, null, 'linha de tabela de faixas não preenche exame pendente');
    await ctx.close();
  }

  /* ---------- 5a-bis. data da coleta ----------
     A data é o eixo da série: errá-la põe o exame no lugar errado da linha do
     tempo. Cada laboratório marca a sua de um jeito, e todos imprimem outras
     datas ao lado — laudo, impressão, nascimento — que não podem vencer. */
  console.log('\n\x1b[1mData da coleta entre as outras datas do laudo\x1b[0m');
  {
    const ctx = await navegador.newContext();
    const p = await novaPagina(ctx, erros);
    const casos = [
      ['campo explícito', ['Material: Sangue Data da coleta: 04/10/2011'], '2011-10-04', 'coleta'],
      ['"Pedido em" na linha da amostra, contra a impressão repetida',
       ['04/01/2021 :: RESULTADO DE EXAME ::',
        'Amostra : SANGUE (EDTA) Pedido em : 18/12/2020 15:16',
        'Data laudo : 29/12/2020 09:37',
        '04/01/2021 :: RESULTADO DE EXAME ::',
        '04/01/2021 :: RESULTADO DE EXAME ::'],                              '2020-12-18', 'coleta'],
      ['sem campo: a mais repetida, ignorando laudo e impressão',
       ['Código da OS: 001-64156-760 Data / Hora: 26/08/2016 - 10:06:46',
        'Nascime/Sexo: 02/07/1984 / Feminino',
        'GLICOSE em 26/08/2016', 'UREIA em 26/08/2016',
        'Data laudo : 30/08/2016'],                                          '2016-08-26', 'estimada'],
      ['nascimento nunca é coleta',
       ['Data Nascimento : 02/04/1984', 'Data da coleta: 23/07/2024'],       '2024-07-23', 'coleta'],
      ['laudo antigo não é descartado por ser antigo',
       ['Data da coleta: 07/08/2012'],                                       '2012-08-07', 'coleta']
    ];
    const obtido = await p.evaluate(cs => cs.map(([,linhas]) =>
      window.EXAMES.extrairDataColeta(linhas.map(raw => ({raw})))), casos);
    casos.forEach(([titulo,,data,origem], i) => {
      igual(obtido[i].data, data, `data — ${titulo}`);
      igual(obtido[i].origem, origem, `origem da data — ${titulo}`);
    });
    await ctx.close();
  }

  /* ---------- 5b. planilha para tabela dinâmica ---------- */
  console.log('\n\x1b[1mPlanilha (CSV longo, uma linha por medição)\x1b[0m');
  {
    const ctx = await navegador.newContext();
    const p = await novaPagina(ctx, erros);
    await importar(p, 'serie-longa.json');
    const r = await p.evaluate(() => {
      const {linhasPlanilha, paraCSV, CSV_COLUNAS, state, byId} = window.EXAMES;
      const linhas = linhasPlanilha(state.historico);
      const csv = paraCSV(CSV_COLUNAS, linhas);
      const medicoes = state.historico.reduce((n, reg) =>
        n + Object.keys(reg.valores).filter(id => byId[id]).length, 0);
      const corpo = csv.replace(/^\ufeff/, '').split('\r\n').filter(Boolean);
      const col = nome => CSV_COLUNAS.indexOf(nome);
      const campos = l => l.split(';');
      /* faixa guardada na coleta, não a de hoje: o T4 livre do laboratório
         mudou de faixa no meio da série e as duas têm que aparecer */
      const limitesT4 = [...new Set(corpo.filter(l => /;t4_livre;/.test(l))
        .map(l => campos(l)[col('Limite superior')]))];
      return {
        colunas: CSV_COLUNAS.length,
        cabecalho: corpo[0].split(';').length,
        linhas: corpo.length - 1,
        medicoes,
        bom: csv.charCodeAt(0) === 0xFEFF,
        aspas: corpo.some(l => l.includes('"HDL (colesterol ""bom""')),
        decimalVirgula: corpo.some(l => /;12,1;/.test(l)),
        primeiraSemAnterior: campos(corpo[1])[col('Valor anterior')] === '',
        temVariacao: corpo.some(l => campos(l)[col('Variação (%)')] !== '' &&
                                     campos(l)[col('Dias desde a anterior')] !== ''),
        origemFaixa: [...new Set(corpo.slice(1).map(l => campos(l)[col('Origem da faixa')]))].sort(),
        limitesT4
      };
    });
    igual(r.cabecalho, r.colunas, 'cabeçalho traz todas as colunas declaradas');
    igual(r.linhas, r.medicoes, 'uma linha por medição, nenhuma perdida ou repetida');
    ok(r.bom, 'arquivo começa com a marca UTF-8 que o Excel pt-BR espera');
    ok(r.decimalVirgula, 'decimais saem com vírgula');
    ok(r.aspas, 'nome com aspas é escapado no CSV');
    ok(r.primeiraSemAnterior, 'primeira medição de um exame não inventa valor anterior');
    ok(r.temVariacao, 'medições seguintes trazem variação e intervalo em dias');
    igual(r.origemFaixa, ['laboratório','padrão do app'], 'a planilha diz de onde veio cada faixa');
    ok(r.limitesT4.length >= 2, 'usa a faixa vigente na data de cada coleta, não a de hoje',
       `limites vistos: ${r.limitesT4.join(' | ')}`);

    /* o botão de verdade, não só a função por trás dele */
    const [baixado] = await Promise.all([
      p.waitForEvent('download', {timeout:15000}).catch(() => null),
      p.click('#btn-hist-planilha')
    ]);
    ok(baixado && /^exames-planilha-\d{4}-\d{2}-\d{2}\.csv$/.test(baixado.suggestedFilename()),
       'o botão baixa o arquivo com nome e extensão certos',
       baixado ? baixado.suggestedFilename() : 'nenhum download');
    ok(/\d+ medição/.test(await p.locator('#hist-status .alert').innerText()),
       'a tela confirma quantas medições foram para a planilha');
    await ctx.close();
  }

  /* ---------- 5h. instalar na tela inicial ----------
     Ícone que não carrega não dá erro visível: o sistema põe um quadrado cinza
     ou a inicial do site, e ninguém descobre até instalar. Então aqui se confere
     que cada arquivo anunciado existe, abre e tem o tamanho que o manifesto diz. */
  console.log('\n\x1b[1mInstalação: manifesto e ícones\x1b[0m');
  {
    const ctx = await navegador.newContext();
    const p = await novaPagina(ctx, erros);
    const man = await p.evaluate(async () => {
      const el = document.querySelector('link[rel="manifest"]');
      if (!el) return null;
      const r = await fetch(el.href);
      return {ok:r.ok, tipo:r.headers.get('content-type'), href:el.href, dados: r.ok ? await r.json() : null};
    });
    ok(man && man.ok, 'o manifesto existe e é servido');
    ok(/manifest\+json/.test(man.tipo || ''), 'servido como application/manifest+json', man && man.tipo);
    const d = man.dados;
    igual([d.name, d.short_name, d.display], ['Analisador de Exames de Sangue', 'Exames', 'standalone'],
       'nome, nome curto e modo de exibição');
    /* caminhos relativos: no GitHub Pages o app mora num subcaminho, e um "/" no
       começo mandaria o atalho para a raiz do domínio, que não é o app */
    ok([d.start_url, d.scope, ...d.icons.map(i => i.src)].every(u => !u.startsWith('/')),
       'nenhum caminho do manifesto começa na raiz do domínio');

    /* todo ícone anunciado tem de abrir E ter o tamanho declarado */
    const medidas = await p.evaluate(async srcs => {
      const base = document.querySelector('link[rel="manifest"]').href;
      return Promise.all(srcs.map(src => new Promise(res => {
        const img = new Image();
        img.onload  = () => res({src, w:img.naturalWidth, h:img.naturalHeight});
        img.onerror = () => res({src, erro:true});
        img.src = new URL(src, base).href;
      })));
    }, d.icons.map(i => i.src));
    for (const i of d.icons){
      const m = medidas.find(x => x.src === i.src);
      if (i.sizes === 'any'){ ok(!m.erro, `ícone ${i.src} carrega`); continue; }
      const [w,h] = i.sizes.split('x').map(Number);
      ok(!m.erro && m.w === w && m.h === h, `ícone ${i.src} carrega em ${i.sizes}`,
         m.erro ? 'não carregou' : `${m.w}×${m.h}`);
    }
    ok(d.icons.some(i => i.purpose === 'maskable'),
       'há um ícone mascarável, senão o Android recorta o desenho');
    /* O Android recorta o ícone mascarável em formas diferentes por aparelho, e só
       garante o círculo central de 80%. Em vez de conferir as coordenadas do SVG,
       olhamos o PNG que vai ser instalado: nenhum pixel do DESENHO (o branco da
       gota) pode cair fora desse círculo. */
    const vazamento = await p.evaluate(async () => {
      const img = new Image();
      await new Promise((ok2, erro) => { img.onload = ok2; img.onerror = erro; img.src = 'icons/mascara-512.png'; });
      const c = document.createElement('canvas');
      c.width = img.naturalWidth; c.height = img.naturalHeight;
      c.getContext('2d').drawImage(img, 0, 0);
      const {data} = c.getContext('2d').getImageData(0, 0, c.width, c.height);
      const meio = c.width/2, seguro = c.width*0.4;
      let fora = 0;
      for (let y = 0; y < c.height; y++)
        for (let x = 0; x < c.width; x++){
          if (Math.hypot(x - meio, y - meio) <= seguro) continue;
          const i = (y*c.width + x)*4;
          /* o fundo é vermelho escuro; o desenho é branco */
          if (data[i] > 200 && data[i+1] > 200 && data[i+2] > 200) fora++;
        }
      return fora;
    });
    igual(vazamento, 0, 'nenhum pixel do desenho cai fora da zona segura do ícone mascarável');

    /* iOS: não lê manifesto para o ícone da tela inicial, nem aceita data: aqui */
    const apple = await p.evaluate(async () => {
      const el = document.querySelector('link[rel="apple-touch-icon"]');
      if (!el) return null;
      const r = await fetch(el.href);
      return {ok:r.ok, href:el.href};
    });
    ok(apple && apple.ok, 'o ícone do iPhone existe e é um arquivo, não data:');
    ok(apple && !apple.href.startsWith('data:'), 'o iOS ignora data: no apple-touch-icon');

    /* e o favicon continua embutido, para o index.html sozinho ter rosto */
    const fav = await p.evaluate(() => {
      const els = [...document.querySelectorAll('link[rel="icon"]')];
      return {n: els.length, embutido: els.every(e => e.getAttribute('href').startsWith('data:'))};
    });
    ok(fav.n === 1 && fav.embutido,
       'o favicon é único e embutido, então funciona com o arquivo aberto do disco',
       JSON.stringify(fav));
    await ctx.close();
  }

  /* ---------- 5i. abrir o app com a rede desligada ----------
     Aqui não se finge nada: a rede do navegador é desligada de verdade e a
     página é RECARREGADA. Só passa se o service worker tiver guardado a página
     e o pdf.js — é a diferença entre "instalado" e um atalho que dá erro. */
  console.log('\n\x1b[1mService worker: abrir com a rede desligada\x1b[0m');
  {
    const ctx = await navegador.newContext();
    const p = await novaPagina(ctx, erros);
    const ativo = await p.evaluate(async () => {
      const reg = await navigator.serviceWorker.ready;
      /* a primeira carga ainda não é controlada; esperamos o worker assumir.
         clients.claim() pode avisar antes de "activated", então esperamos os dois */
      if (!navigator.serviceWorker.controller)
        await new Promise(r => navigator.serviceWorker.addEventListener('controllerchange', r, {once:true}));
      const sw = reg.active;
      if (sw && sw.state !== 'activated')
        await new Promise(r => sw.addEventListener('statechange', function v(){
          if (sw.state === 'activated'){ sw.removeEventListener('statechange', v); r(); }
        }));
      return {estado: sw && sw.state, controla: !!navigator.serviceWorker.controller};
    });
    igual(ativo, {estado:'activated', controla:true}, 'o service worker instala e assume a página');

    const guardados = await p.evaluate(async () => {
      const nomes = await caches.keys();
      const c = await caches.open(nomes.find(n => n.startsWith('exames-')));
      return {
        caches: nomes.length,
        pdfjs: !!(await c.match('./vendor/pdf.min.mjs')),
        worker: !!(await c.match('./vendor/pdf.worker.min.mjs')),
        pagina: !!(await c.match('./index.html')),
        icone: !!(await c.match('./icons/icone-512.png'))
      };
    });
    igual(guardados, {caches:1, pdfjs:true, worker:true, pagina:true, icone:true},
       'página, pdf.js e ícones ficam guardados, num cache só');

    await p.reload();
    ok(await p.locator('#pill-offline').isVisible(), 'o app avisa que já abre sem internet');

    /* agora sim: servidor no chão, e recarga */
    await derrubarServidor();
    await p.reload();
    ok(await p.locator('#card-upload').isVisible(),
       'a página abre inteira com o servidor fora do ar');
    await lerPdf(p, 'laudo-blocos.pdf');
    const semRede = await p.evaluate(() => ({...window.EXAMES.state.values}));
    ok(semRede.glicose > 0 && semRede.colesterol_total > 0,
       'e lê um PDF, porque o pdf.js também está guardado',
       `glicose ${semRede.glicose}, colesterol ${semRede.colesterol_total}`);
    await levantarServidor();
    await ctx.close();
  }

  /* ---------- 5j. o cache não pode esconder uma correção ----------
     Este é o perigo de verdade num programa que lê exame: publicar uma correção
     de leitura e o navegador continuar servindo a versão com o bug. A regra é
     rede primeiro para a página — o cache só entra quando a rede falha. Para
     provar as duas direções, plantamos uma página falsa no cache. */
  console.log('\n\x1b[1mService worker: o cache não esconde uma correção\x1b[0m');
  {
    const ctx = await navegador.newContext();
    const p = await novaPagina(ctx, erros);
    await p.evaluate(async () => {
      await navigator.serviceWorker.ready;
      if (!navigator.serviceWorker.controller)
        await new Promise(r => navigator.serviceWorker.addEventListener('controllerchange', r, {once:true}));
    });
    const plantar = () => p.evaluate(async () => {
      const nome = (await caches.keys()).find(n => n.startsWith('exames-'));
      const c = await caches.open(nome);
      /* o data: no ícone evita que esta página de mentira peça /favicon.ico, que
         com o servidor no chão viraria um erro de console e derrubaria a suíte */
      const falsa = new Response('<!doctype html><title>x</title><link rel="icon" href="data:,"><body>PAGINA-DO-CACHE</body>',
        {status:200, headers:{'Content-Type':'text/html; charset=utf-8'}});
      for (const u of ['./', './index.html']) await c.put(u, falsa.clone());
    });

    await plantar();
    await p.reload();
    ok(!(await p.content()).includes('PAGINA-DO-CACHE'),
       'com rede, a página vem da rede mesmo havendo cópia guardada');
    ok(await p.locator('#card-upload').isVisible(), 'e é o app de verdade que aparece');

    /* derrubar o servidor ANTES de plantar: com ele de pé, a gravação em segundo
       plano do próprio service worker ainda pode estar a caminho e desfaria o plantio */
    await derrubarServidor();
    await plantar();
    await p.reload();
    ok((await p.content()).includes('PAGINA-DO-CACHE'),
       'sem servidor, aí sim o cache responde');
    await levantarServidor();
    await ctx.close();
  }

  /* ---------- 5k. versão nova não fica presa atrás da aba aberta ----------
     Um service worker novo só assume quando TODAS as abas antigas fecham. Num app
     que a pessoa deixa aberto no celular, isso pode levar dias — e ela seguiria
     com a versão velha sem saber. Por isso o app avisa e deixa ela decidir. */
  console.log('\n\x1b[1mService worker: versão nova avisa em vez de esperar\x1b[0m');
  {
    const ctx = await navegador.newContext();
    const p = await novaPagina(ctx, erros);
    await p.evaluate(async () => {
      await navigator.serviceWorker.ready;
      if (!navigator.serviceWorker.controller)
        await new Promise(r => navigator.serviceWorker.addEventListener('controllerchange', r, {once:true}));
    });
    ok(await p.locator('#aviso-versao').isHidden(),
       'na primeira instalação não há o que avisar');

    sufixoSw = '\n/* versão nova publicada durante o teste */\n';
    await p.evaluate(() => navigator.serviceWorker.getRegistration().then(r => r.update()));
    await p.waitForSelector('#aviso-versao:not(.hidden)', {timeout: 15000});
    ok(true, 'ao sair uma versão nova, o app avisa');

    await p.click('#btn-atualizar');
    await p.waitForFunction(() => document.querySelector('#aviso-versao').classList.contains('hidden'),
      null, {timeout: 15000});
    ok(await p.locator('#card-upload').isVisible(), 'depois de atualizar, o app recarrega inteiro');
    const assumiu = await p.evaluate(async () => {
      const r = await navigator.serviceWorker.getRegistration();
      return {controla: !!navigator.serviceWorker.controller, esperando: !!r.waiting};
    });
    igual(assumiu, {controla:true, esperando:false},
       'a versão nova assumiu e não ficou nenhuma esperando');
    sufixoSw = '';
    await ctx.close();
  }

  /* ---------- 6. o app se vira sem internet ----------
     Aqui NÃO sobrescrevemos window.PDFJS_SOURCES: é a lista de verdade que está
     sendo testada. Tudo que não for do próprio site é bloqueado, então só passa
     se a cópia em vendor/ for encontrada e carregada. Foi assim que apareceu o
     bug do import sem "./", que caía calado no CDN. */
  console.log('\n\x1b[1mAutonomia: funciona sem internet\x1b[0m');
  {
    const ctx = await navegador.newContext();
    const p = await ctx.newPage();
    const errosOff = [], externas = [];
    p.on('pageerror', e => errosOff.push('pageerror: ' + e.message));
    p.on('console', m => { if (m.type() === 'error') errosOff.push('console: ' + m.text()); });
    await p.route('**/*', rota => {
      const u = rota.request().url();
      if (u.startsWith(`http://localhost:${PORTA}`) || u.startsWith('blob:') || u.startsWith('data:'))
        return rota.continue();
      externas.push(u);
      return rota.abort();
    });
    await p.goto(`http://localhost:${PORTA}/index.html`);
    await p.setInputFiles('#file', path.join(fixtures, 'laudo-blocos.pdf'));
    let leu = true;
    try { await p.waitForSelector('#card-values:not(.hidden)', {timeout:60000}); }
    catch { leu = false; }
    ok(leu, 'lê o PDF com a rede bloqueada', errosOff.slice(0,2).join(' | '));
    igual(externas, [], 'não faz nenhuma requisição externa');
    if (leu){
      const n = await p.evaluate(() => Object.keys(window.EXAMES.state.values).length);
      ok(n >= 20, 'extração completa mesmo offline', `${n} exames`);
    }
    ok(errosOff.length === 0, 'nenhum erro de console offline', errosOff.slice(0,2).join(' | '));
    await ctx.close();
  }

  ok(erros.length === 0, 'nenhum erro de console durante a suíte', erros.slice(0,3).join(' | '));
} finally {
  await navegador.close();
  servidor.close();
}

console.log(`\n${passou} verificação(ões) passaram, ${falhas.length} falharam.`);
if (falhas.length){ console.log('\nFalhas:'); falhas.forEach(f => console.log(' - ' + f)); process.exit(1); }
