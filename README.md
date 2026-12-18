# Analisador de Exames de Sangue

Aplicativo de página única (um `index.html`) que lê o **PDF de um laudo laboratorial
brasileiro**, extrai os resultados e monta uma análise explicada — em **linguagem simples**
ou em **linguagem técnica**, alternável com um clique.

> ⚕️ **Não é um diagnóstico e não é um dispositivo médico.** Este é um projeto pessoal,
> educativo, **sem validação clínica e sem revisão por profissional de saúde**. Ele compara
> resultados com faixas de referência gerais e não conhece histórico, sintomas nem
> medicamentos de quem fez o exame. Nada que ele escreve é recomendação médica.
> Quem interpreta o seu caso é o seu médico.
>
> Se você clonou este repositório: leia a [licença](LICENSE) antes de usar ou distribuir.
> O software é fornecido **sem garantia de qualquer tipo**, e o risco do uso é de quem usa.

## Como usar

Abra o `index.html` no navegador (duplo clique já funciona) ou publique a pasta como
site estático. Não há build, dependências de projeto nem servidor.

1. **Envie o laudo**: o PDF, um arquivo `.txt` já extraído, ou o texto colado no botão
   *📋 Colar texto* (ou clique em *Ver exemplo*, ou digite os valores à mão).
2. **Confira os valores** lidos e complete seu perfil: sexo, idade, peso, altura,
   circunferência abdominal, pressão arterial, horas de jejum, gestação, atleta.
3. **Analise** e leia o relatório, alternando entre *Explicação simples* e *Técnico*.
   Dá para imprimir, salvar em PDF e baixar os dados em JSON.

A pressão arterial aceita as duas formas de escrever: `120 / 80` ou `12 / 8`.

Os arquivos **não saem do seu computador**: a leitura do PDF acontece dentro do navegador,
e nada é enviado a servidor nenhum.

A biblioteca [pdf.js](https://mozilla.github.io/pdf.js/), que faz a leitura, vem da pasta
`vendor/` — versionada junto com o app justamente para que ele funcione **sem internet** e
sem depender de CDN. Se por algum motivo ela faltar, o app recorre a três CDNs em sequência.
Para regravá-la a partir do `node_modules`:

```bash
npm install && npm run vendor
```

**Para usar no celular sem publicar nada**, sirva a pasta na sua rede local:

```bash
npx serve .        # mostra um endereço como http://192.168.0.10:3000
```

Abra esse endereço no celular, com os dois aparelhos no mesmo Wi-Fi. O histórico de cada
aparelho é independente — quem viaja entre eles é o arquivo `historico-exames-*.json`.

## Publicar

Publicar dá ao app um endereço fixo, que abre no celular em qualquer lugar, sem depender de
computador ligado. Os dados continuam **no navegador de quem usa** — o que é publicado é o
app vazio.

O app está no **GitHub Pages**, que não pede cartão nem conta nova, mas exige repositório
público (Pages em repositório privado é recurso pago).

**Settings → Pages → Source: Deploy from a branch → `main` / `(root)` → Save.**

Em um ou dois minutos o app está em `https://<usuário>.github.io/<repositório>/`.

Repare no subcaminho: o app não fica na raiz do domínio. É por isso que os caminhos internos
são relativos (`./vendor/…`) e não absolutos — a suíte cobre esse cenário. O arquivo `.nojekyll`
impede que o GitHub processe a pasta com Jekyll.

Para ficar fora dos buscadores, o que vale é a `<meta name="robots" content="noindex, nofollow">`
no próprio HTML: o `robots.txt`, que também está aqui, só é lido na raiz de um domínio.

### Instalar na tela inicial

- **iPhone/iPad:** Safari → **Compartilhar → Adicionar à Tela de Início**. Abre em tela cheia,
  sem a barra do navegador.
- **Android:** Chrome → menu **⋮ → Adicionar à tela inicial**.
- **PC:** Chrome ou Edge → o ícone de instalar na barra de endereço, ou **⋮ → Instalar**. Vira
  uma janela própria, com ícone na barra de tarefas.

O ícone é uma gota com uma linha de tendência vazada dentro: de longe lê-se a gota, de perto
aparece o gráfico. Ele vive em `icons/`, gerado de um desenho só por `npm run icones`, que
renderiza o SVG num Chromium de verdade — o que o navegador mostra é o que vai para o arquivo.
São quatro saídas porque cada sistema quer uma coisa:

| arquivo | para quê |
|---|---|
| `icone-192.png`, `icone-512.png` | o ícone comum, com cantos arredondados |
| `mascara-512.png` | Android, que recorta o ícone em círculo, squircle ou gota conforme o aparelho; o desenho cabe inteiro no círculo central de 80%, e a suíte confere pixel a pixel |
| `apple-touch-icon.png` | iOS, que não lê o manifesto e não aceita `data:` aqui |
| favicon embutido no HTML | para o `index.html` sozinho, aberto do disco, ainda ter rosto |

O `manifest.webmanifest` usa **caminhos relativos**: no GitHub Pages o app mora num subcaminho,
e um `/` no começo mandaria o atalho para a raiz do domínio.

### Abrir sem internet

O `sw.js` guarda a página, o pdf.js e os ícones, então o app instalado **abre sem rede**. A
análise sempre foi local; o que ainda dependia da internet era baixar a própria página.

O perigo de um cache num programa que lê exame é servir uma versão velha calada: sai uma
correção de leitura e o navegador segue mostrando a versão com o bug. Por isso a regra **não** é
"cache primeiro":

- a **página** vem da rede primeiro sempre que há rede, com 4 segundos de paciência e
  revalidação (`cache: 'no-cache'`, que no GitHub Pages evita aceitar a cópia de até 10 minutos
  do cache HTTP); o cache só entra quando a rede falha ou demora demais;
- os **arquivos fixos** (pdf.js, ícones) saem do cache na hora e são rebaixados em segundo
  plano, então se curam sozinhos na visita seguinte;
- ao trocar a versão do pdf.js ou os ícones, troque `VERSAO` no `sw.js`: isso descarta o cache
  inteiro.

Uma versão nova de service worker só assume quando todas as abas antigas fecham — num app que
se deixa aberto no celular, isso pode levar dias. Então o app **avisa** e oferece *Atualizar
agora*.

Dois cuidados que a suíte aprendeu na marra:

1. `context.setOffline(true)` do Playwright **não alcança o service worker**: ele continua
   buscando no servidor, e o teste de modo offline passava sem o worker ter feito nada. A única
   forma honesta de testar é **derrubar o servidor** — é o que a suíte faz.
2. O cache HTTP do próprio Chromium também responde com a rede desligada, então o servidor de
   teste manda `Cache-Control: no-store`.

O histórico do celular é separado do histórico do computador: cada navegador guarda o seu. Para
levar um para o outro, use *Baixar histórico* e *Importar histórico*.

## Laudo em texto, quando o PDF resiste

Além do PDF, o app aceita **arquivo `.txt`** e **texto colado**. As três entradas caem no
mesmo lugar: o app sempre trabalhou sobre *linhas de texto*, e o PDF é só uma das origens.

Isso **não** existe por ser mais preciso. Medido nos mesmos 24 laudos reais, o texto extraído
por fora (PDF24) empata com o leitor interno em tudo — data da coleta (22/22 nos dois), faixas
do laboratório (222 nos dois), perfil, incoerências. Existe como **saída de emergência**: se um
laudo novo derrotar o leitor, dá para extrair o texto por fora e seguir.

Uma regra ao colar: **não reorganize o texto**. A quebra de linha original é o que mantém o
resultado e a sua faixa de referência na mesma linha; junte-as e o app perde a associação.

Vale avisar que extrair texto por fora **não resolve laudo escaneado**: num PDF que é só
imagem, o extrator externo devolve um arquivo vazio, como o leitor interno.

## O que ele faz

- **Leitura do PDF** reconstruindo as linhas pelas coordenadas do texto, o que cobre os
  dois formatos mais comuns nos laudos brasileiros: tabela (`Hemoglobina: 12,3 g/dl 13,0 A 17,5 g/dl`)
  e bloco (`TÍTULO DO EXAME` … `RESULTADO: 596 pg/mL`).
- **~70 exames reconhecidos** por sinônimos (hemograma, lipídios, glicemia, função renal
  e hepática, tireoide, vitaminas, ferro, minerais, inflamação, marcadores cardiovasculares).
- **Faixas do próprio laboratório**: quando o laudo declara a referência, ela é extraída e
  usada no lugar da faixa genérica — respeitando sexo, descartando faixas pediátricas e
  rejeitando faixas incompatíveis com a ordem de grandeza do resultado. Exames cuja referência
  é uma **meta** (LDL, ApoB, triglicerídeos: "desejável até X") não aceitam faixa populacional
  de dois lados no lugar do alvo — a ApoB de 128 mg/dL cabe no 46–174 do laboratório e ainda
  assim está acima de qualquer alvo terapêutico.
- **Conversão de unidades** (mmol/L, µmol/L, nmol/L, mcg/dL, 10³/µL, mil/mm³ etc.).
- **Checagem de coerência interna**: um laudo tem relações fixas entre os próprios números —
  HCM é hemoglobina ÷ hemácias, VCM é hematócrito ÷ hemácias, o colesterol total é a soma das
  frações, a bilirrubina direta não passa da total, os percentuais do diferencial somam 100.
  Quando as contas não fecham, a tela de conferência avisa, marca os campos envolvidos e aponta
  o valor que entra em mais contas erradas. É o único jeito de pegar um erro de leitura cujo
  número, isolado, parece plausível.
- **Defesas contra ler o número errado**: tabelas de *resultados anteriores* são ignoradas (os números
  são reais, mas de outras coletas), números seguidos de palavras que não são unidade ("12 horas") são
  descartados, linhas de referência continuadas pertencem ao exame da linha anterior, e a etiqueta
  `PDF` de cada valor mostra, ao passar o mouse, a linha exata do laudo de onde ele saiu.
- **Cálculos derivados**: IMC, LDL por Friedewald, colesterol não-HDL, índice de Castelli,
  razão TG/HDL, **relação ureia/creatinina**, **relação ApoB/ApoA-1**, HOMA-IR, glicemia média
  estimada, TFG por CKD-EPI 2021, saturação de transferrina, bilirrubina indireta, relação
  AST/ALT, cálcio corrigido, razão neutrófilos/linfócitos.
  Os cálculos não formam uma seção à parte: cada um aparece **dentro do grupo dos exames que o
  originaram** — Castelli ao lado do LDL, De Ritis ao lado das enzimas do fígado, ureia/creatinina
  ao lado da creatinina. Os que viram exame (LDL de Friedewald, TFG, HOMA-IR, não-HDL, saturação
  de transferrina) entram como resultado, marcados como calculados, e não são repetidos.
- **Exames irmãos cadastrados de propósito**: glicose e insulina pós-prandiais, calcitriol
  (a vitamina D ativa), testosterona livre, SHBG, relação insulina/glicose, cloreto e os
  absolutos de eosinófilos, basófilos e monócitos. Vários existem para que o exame principal
  não receba o valor do parente: `GLICOSE POST PRANDIAL 108` era lido como glicemia de jejum,
  e `1,25(OH) VITAMINA D (CALCITRIOL)` como vitamina D. Com o parente cadastrado, o índice de
  sinônimos resolve sozinho, porque casa sempre o nome mais longo.
- **Cobre sérico, vitamina C e nitrogênio ureico (BUN)**. O BUN mede a mesma coisa que a
  ureia noutra escala (ureia = BUN × 2,14) e alguns laudos trazem os dois lado a lado —
  confundir um pelo outro subestima a ureia em mais da metade, e há uma regra de coerência
  conferindo a conta.
- **Exames de urina são ignorados de propósito.** Eles usam os mesmos nomes em outra escala:
  `Albumina urinária: 4,30 μg/mL` era lida como albumina do sangue em g/dL — valor plausível e
  completamente errado.
- **Hormônios do eixo reprodutivo**: FSH, LH, estradiol, progesterona, prolactina, DHEA,
  DHEA-S, androstenediona, além de T4 total e anti-tireoglobulina na tireoide.
  Em mulher, FSH, LH, estradiol e progesterona **não recebem faixa fixa**: o laboratório
  imprime cinco ou seis, por fase do ciclo e estado menopausal — o estradiol vai de 18 a 570
  pg/mL dentro do mesmo mês normal. Classificar por uma delas às cegas erraria em silêncio,
  então o app registra o valor, acompanha a série ao longo dos anos e diz que a leitura
  depende da fase. Para homem, que não tem ciclo, a faixa vale normalmente.
- **Padrões cruzados** apresentados como hipóteses para discutir com o médico: anemia
  ferropriva, anemia macrocítica, pré-diabetes e diabetes, resistência à insulina,
  dislipidemia aterogênica, critérios laboratoriais de síndrome metabólica, hipo e
  hipertireoidismo, padrão hepatocelular e colestático, filtração renal reduzida,
  deficiência de vitamina D, entre outros.
- **Ordenação por relevância clínica**, e não por tamanho do desvio: cada exame tem um peso
  (`PESO_CLINICO`) e sobe de prioridade quando participa de um padrão encontrado
  (`PADRAO_EXAMES`). O que raramente decide conduta sozinho — CHCM, hemácias, percentuais do
  diferencial — fica recolhido num bloco de "menor peso clínico".
- **Exames que faltaram**: a partir dos achados, o app lista o que *não* foi medido e ajudaria,
  com o motivo de cada sugestão (anemia sem saturação de transferrina, reticulócitos ou PCR;
  dislipidemia sem ApoB ou Lp(a); alteração metabólica sem albuminúria na urina; e assim por diante).
- **Impressão pensada para levar ao médico**: o formulário de conferência fica fora do papel,
  os blocos recolhidos são abertos e entra uma tabela compacta com todos os exames, resultado,
  referência e situação.
- **Valores de alerta** que sugerem procurar avaliação médica sem esperar a rotina.
- **Perguntas para levar à consulta**, geradas a partir dos padrões encontrados.

## Planilha para tabela dinâmica

O botão **📊 Baixar planilha** exporta o histórico inteiro em CSV, **uma linha por medição** —
formato longo, de propósito. Numa tabela dinâmica, data, grupo, exame e situação viram filtros e
eixos, e aí dá para perguntar o que o relatório não responde: o que saiu da faixa em cada ano,
peso contra triglicerídeos, quantas coletas cada exame tem. O formato largo (exames nas linhas,
datas nas colunas) é mais bonito de olhar e inútil de pivotar.

São 27 colunas: `Data`, `Ano`, `Mês`, `Coleta nº`, `Grupo`, `Exame`, `ID`, `Unidade`, `Valor`,
`Limite inferior`, `Limite superior`, `Referência`, `Origem da faixa`, `Situação`,
`Fora da faixa`, `Origem do valor`, `Valor anterior`, `Variação`, `Variação (%)`,
`Dias desde a anterior`, e o perfil da coleta (`Idade`, `Peso`, `Altura`, `Cintura`,
`PA sistólica`, `PA diastólica`, `Jejum`).

A `Situação` e os limites são os **vigentes na data daquela coleta**, não os de hoje — é o que a
coleta guardou. Quando um laboratório muda a faixa no meio da série, a planilha mostra as duas.

O arquivo sai com ponto e vírgula, decimais com vírgula e marca de codificação UTF-8: o Excel em
português abre com duplo clique, sem assistente de importação e sem acento quebrado.

> ⚠️ **A planilha não é backup.** Ela é só leitura e perde o que o app precisa para reimportar.
> Quem guarda seus exames é o arquivo JSON do histórico.

## O leitor aponta onde ele mesmo falhou

Pedir que a pessoa confira quarenta e cinco valores é pedir que ela não use o app. Mas o
leitor sabe dizer **quais linhas tinham forma de resultado e não viraram valor nenhum** —
rótulo, separador, número e unidade, sem exame reconhecido. Ele mostra essa lista depois de
ler o laudo:

> 🔍 **9 linhas pareciam resultado e eu não reconheci.** Em vez de você conferir tudo, confira
> estas — é onde o leitor falhou.

A lista só serve se for curta e verdadeira, então o que claramente não é resultado fica de
fora: rodapé e carimbo, linha de faixa de referência e parágrafo explicativo. Medido em 24
laudos reais, sobram cerca de **duas por laudo**, e são exames que o app de fato não conhece
(cobre, vitamina C, estradiol, FSH, prolactina, DHEA, anti-HBs, creatinina urinária).

Foi varrendo essa lista à mão que apareceram as plaquetas em `milhares/mm3` e a
`Insulinemia de Jejum` que o leitor ignorava em silêncio.

## Histórico de exames

O histórico vive em **duas camadas**, e a distinção importa:

- **IndexedDB do navegador** — a conveniência do dia a dia: abriu o app, seus exames estão lá.
- **O arquivo `historico-exames-AAAA-MM-DD.json`** — a **fonte de verdade**. Armazenamento de
  navegador é cache, não arquivo: limpar os dados do site apaga tudo. Baixe o arquivo de tempos
  em tempos e guarde junto dos PDFs originais. É ele que atravessa trocas de computador.

Como funciona:

- **Sexo e idade são lidos do cabeçalho do laudo** quando estão lá (`Sexo: M`, `(45 anos)`,
  `Data de Nascimento`), porque decidem faixas de referência — deixar isso no padrão do formulário
  já trocou a faixa de TGP de um paciente.
- A **data da coleta é lida do próprio laudo** (`DATA DA COLETA`, com vários formatos aceitos;
  na ausência, a data que mais aparece no documento, ignorando datas antigas como a de nascimento).
- Cada valor guarda a **faixa de referência vigente naquela data**. Isso não é preciosismo:
  laboratórios mudam método e faixa — no mesmo laboratório, o T4 livre passou de `0,89–1,61`
  para `0,96–1,73` em quatro meses. Aplicar a faixa de hoje ao passado inventaria alterações
  que nunca existiram.
- A chave é a **data da coleta**, nunca o nome do arquivo. Dois PDFs do mesmo dia (laudos de
  unidades diferentes) **se somam** no mesmo exame em vez de duplicar.
- Com dois ou mais exames, o relatório ganha o card **Evolução**, com **todos** os exames do laudo
  e sparkline sobre a faixa de referência. Nada é filtrado: a ordem é que trabalha, trazendo para
  cima o que mudou mais do que aquele exame costuma oscilar (o limiar é por exame — 5% no PSA e na
  creatinina, 25% no ferro sérico e na CPK), o que cruzou a faixa e o que segue alterado. Exames sem
  par no laudo anterior aparecem como *primeira medida*.
- **Nenhum exame some do histórico.** Um exame que você mediu antes e não pediu nesta coleta
  continua na tabela, com a última medida e a data dela: se estava **fora da faixa**, fica no fim
  do seu grupo, que é onde você vai conferi-lo; se estava dentro, fica numa lista ao pé da tabela,
  fechada, para não afogar os resultados de hoje. Em 26 coletas reais isso são 7 linhas a mais na
  tabela e 55 na lista.
- **Achado persistente fala do presente.** A contagem de "fora da referência em N coletas seguidas"
  vale dentro das últimas cinco coletas — a aberta e as quatro anteriores. Sem essa janela, um
  exame alterado em 2021 e nunca mais pedido aparecia ao lado dos achados de hoje. Quando a corrida
  é mais longa que a janela, ela é dita logo abaixo, com a direção do conjunto.
- **Qual exame analisar é escolha sua.** O app não abre nada sozinho: no histórico, "Abrir análise"
  leva direto ao relatório daquele exame, com a evolução calculada **até a data dele**. Abrir um
  exame do meio mostra a evolução até aquele ponto, e não a história inteira.

O arquivo exportado:

```jsonc
{ "versao": 1,
  "exames": [
    { "data": "2026-05-08",
      "perfil": { "sexo": "M", "idade": 67, "peso": 78, "cintura": 98, "pa": "120/80" },
      "valores": {
        "t4_livre": { "v": 1.25, "un": "ng/dL", "ref": [0.89, 1.61], "refLab": true, "origem": "pdf" }
      } } ] }
```

### Leitura da série

Com histórico, o relatório ganha um segundo card com três análises que exame isolado nenhum
responde. O que separa sinal de ruído nelas é o **RCV** (valor de mudança de referência, ou
diferença crítica), `RCV = 1,41 × 1,96 × √(CVa² + CVi²)`, onde `CVi` é a variação biológica
intraindividual do exame. Os CVi usados são estimativas de literatura e o CVa entra como uma
constante conservadora — por isso o app trata os resultados como suporte, não como veredito.

1. **Achados persistentes**, com a direção junto — "hemoglobina abaixo da referência em 11 coletas
   seguidas, **em melhora**: 9,2 → 12,1 g/dL". Dizer só "sempre abaixo" esconderia uma recuperação
   de 3 g/dL. É a repetição que transforma um achado isolado em algo a investigar; a própria
   definição de doença renal crônica exige persistência por ≥3 meses.
2. **Tendências**, separadas pela natureza do exame antes de qualquer estatística:
   - **exames sentinela** (`SENTINELA`) — PSA, creatinina e TFG, TSH e T4 livre, PTH e cálcio,
     hemoglobina e plaquetas, enzimas hepáticas, HbA1c: aqui a tendência **é** o sinal, e uma
     direção sustentada pode anteceder doença mesmo com tudo dentro da faixa. Cada um traz uma
     linha dizendo por que acompanhar, e o critério é mais sensível;
   - **exames que respondem a hábito, tratamento ou variação natural** — lipídios, glicose,
     ferro, vitaminas, CPK: a tendência importa, mas conta outra história. Ficam num bloco
     recolhido e exigem variação bem maior para aparecer;
   - **exames em que tendência não diz nada** (`SEM_TENDENCIA`) — percentuais do diferencial,
     índices derivados de outro exame: ficam fora da análise, porque ali uma "tendência" é
     aritmética ou ruído.

   Dentro disso, três formas possíveis, escolhidas por comparação de modelos — descrever
   um salto como "subindo X por ano" mente sobre o formato da série:
   - **reta** — inclinação em **unidades por ano**; para o PSA, também o **tempo de duplicação**;
   - **mudança de patamar** — subiu (ou caiu) e estabilizou noutro nível, com a data do salto;
   - **reversão** — subiu e voltou a cair (ou o contrário), com o pico e o quanto recuou desde ele,
     dizendo se a volta já supera a oscilação esperada ou ainda não.

   Em todos os casos: ≥3 coletas, ≥6 meses e variação total acima do RCV. Uma tendência que
   atravessa uma troca de faixa do laboratório vem marcada, porque parte da variação pode ser
   troca de método.
3. **Fora do seu padrão** — a partir de 5 coletas, compara o valor de hoje com a sua própria média e
   dispersão. Para exames de baixo *índice de individualidade* (`CVi/CVg < 0,6`, caso de hemoglobina,
   creatinina, cálcio e sódio), a faixa populacional é um guia ruim: um valor "normal" que foge do seu
   histórico diz mais que a faixa impressa no laudo.

Há ainda um aviso automático de **troca de método**: quando a faixa declarada pelo laboratório muda
entre duas coletas, o método provavelmente mudou, e valores de métodos diferentes não são
diretamente comparáveis. Foi o que aconteceu com o T4 livre entre maio e setembro de 2026.

Os PDFs originais **não** são guardados pelo app — você já os tem, e incluí-los no arquivo daria
a falsa impressão de backup completo.

## Limitações conhecidas

- Laudos **escaneados como imagem** (sem camada de texto) não são lidos — não há OCR.
  Nesse caso o app avisa e oferece a digitação manual.
- As faixas de referência são de **adultos**; gestação e pediatria não são contempladas
  (o app avisa quando "gestante" está marcado).
- **O leitor de PDF foi calibrado em poucos formatos.** Dois laudos reais de um laboratório e dois
  sintéticos cobrem os leiautes mais comuns (blocos e tabela), mas cada laboratório inventa o seu.
  Em formato desconhecido a leitura pode vir incompleta — por isso o passo 2 existe.
- A leitura automática pode errar em formatos incomuns. Por isso o passo 2 sempre mostra
  os valores lidos, editáveis, com a etiqueta `PDF` no que veio do laudo e `LAB` no que
  usa a faixa do laboratório.

## Testes

```bash
npm install
npx playwright install chromium   # só na primeira vez
npm test
```

A suíte roda o app de verdade num Chromium headless e confere 303 comportamentos. Ela existe
principalmente para **não deixar o app viciar num único laudo e num único paciente**:

| Fixture | O que protege |
|---|---|
| `laudo-blocos.pdf` | formato de laudo em blocos (`TÍTULO` … `RESULTADO:`), com as armadilhas que já causaram bugs: rodapé entre o cabeçalho e o resultado, `(A1C)`, seção pediátrica, faixas por sexo, percentual e absoluto na mesma linha, meta terapêutica × faixa populacional |
| `laudo-tabela.pdf` | formato de laudo em tabela, de outro laboratório fictício, com abreviações pontuadas (`V.C.M.`) — foi ele que revelou que o leitor estava preso a um único leiaute |
| `laudo-bullets.pdf` | resultados marcados com hífen (`- COLESTEROL HDL : 32 mg/dL`), nota com "jejum de 12 horas", referência continuada em outra linha e **tabela de resultados anteriores** — três formas diferentes de o leitor pegar o número errado |
| `laudo-coagulacao.pdf` | bloco de coagulação, em que o MESMO exame sai impresso em três escalas (12,5 segundos, 98% de atividade, INR 1,05) — e um valor que só existe sob o cabeçalho, sem a palavra "resultado" na linha, com uma "Relação (R)" logo abaixo esperando para ser confundida com ele |
| `laudo-colunas.pdf` | referência numa coluna à direita, em corpo menor: a linha de base dela fica acima da do resultado e, com tolerância fixa de agrupamento, cada faixa ia parar no exame seguinte. Traz também um exame que o app não conhece (cobre), cuja faixa era herdada pelo exame de cima |
| `casos/*.json` | quinze perfis clínicos que o autor do app não tem: anemia ferropriva em mulher jovem, gestante, diabetes com síndrome metabólica, atleta com hipertireoidismo, padrão colestático com plaquetopenia, potássio crítico com função renal reduzida, um hemograma internamente incoerente, e oito perfis de coagulação e imunologia — cada um cobrindo um ramo dos padrões novos, com as asserções negativas que impedem dois ramos de disparar ao mesmo tempo |
| `serie-longa.json` | série de 11 coletas em 2,7 anos: persistência com direção, reversão, mudança de patamar, tendência com tempo de duplicação, troca de método, valores calculados no histórico |

Um último bloco carrega o app com **toda a rede bloqueada** e exige que ele ainda leia o PDF, sem
nenhuma requisição externa. Foi ele que revelou que o `vendor/` nunca havia funcionado: o import
sem `./` virava um *bare specifier*, falhava calado e o app caía no CDN.

Os cinco laudos em PDF são **sintéticos** — foram gerados a partir dos `.html` ao lado deles e não
correspondem a nenhuma pessoa. A série longa foi **de-identificada** a partir de um histórico real:
datas deslocadas por um valor fixo (mantendo os intervalos), perfil substituído por um sintético e
valores perturbados em ±2%, bem abaixo de qualquer RCV. Ela preserva os *formatos* das séries, que
é o que a suíte precisa testar, e não os resultados de ninguém.

## Estrutura do código

Tudo vive em `index.html`, em seções numeradas dentro do `<script type="module">`:

| Seção | Conteúdo |
|---|---|
| 1 | Base de referência (`CATS` e `ANALYTES`): grupos por sistema, sinônimos, unidades, faixas por sexo, textos leigo/técnico |
| 2 | Utilidades: normalização, números no formato brasileiro, índice de sinônimos |
| 3 | Leitura do PDF: reconstrução de linhas, extração de valores e das faixas do laboratório |
| 4 | Classificação (normal / abaixo / acima / atenção) |
| 4b | Coerência interna do laudo (`COERENCIA`, `checarCoerencia`) |
| 5 | Cálculos derivados (cada um com o grupo a que pertence) |
| 6 | Padrões cruzados (`PADRAO_EXAMES` liga cada padrão aos exames que ele envolve) |
| 6b | Sugestão de exames ausentes (`sugerirExames`) |
| 7–10 | Interface, relatório, exportação e eventos |
| 11 | Histórico: IndexedDB, data da coleta, exportar/importar, evolução e sparkline |
| 13 | Leitura da série: persistência, tendência com inclinação por ano, faixa pessoal, RCV |
| 12 | Início: carrega o histórico e o último perfil usado |

Para acrescentar um exame, basta adicionar um objeto em `ANALYTES` com `id`, `nome`,
`cat`, `un`, `ali` (sinônimos como aparecem nos laudos), `ref` e os textos `simples`,
`tecnico`, `alto` e `baixo`.

O objeto `window.EXAMES` expõe as funções internas (`extractFromLines`, `classify`,
`computeDerived`, `findPatterns`…) para inspeção no console e para testes automatizados.

## Licença

[MIT](LICENSE) — você pode usar, copiar, modificar e distribuir, inclusive comercialmente,
desde que mantenha o aviso de copyright e a licença junto.

A parte que importa aqui é a cláusula final, em maiúsculas no arquivo: o software é fornecido
**"AS IS", sem garantia de qualquer tipo**, e o autor não responde por nenhum dano decorrente
do uso. Traduzindo para o caso concreto desta ferramenta: se alguém pegar este código e tratar
a saída dele como orientação médica, a responsabilidade é de quem fez isso.
