/**
 * docxImporter.js
 * Módulo responsável por importar bancos de questões em arquivos Microsoft Word (.docx),
 * extrair imagens embutidas, preservar estilos ricos (negrito, itálico, tabelas, sobrescrito)
 * e segmentar as questões objetivas e discursivas automaticamente.
 */

import { Logger } from '../logger.js';
import { QuestionParser } from '../parser.js';
import { HtmlSanitizer } from '../editor/htmlSanitizer.js';
import { LatexHelper } from '../editor/latexHelper.js';
import { OmmlConverter } from './ommlConverter.js';
import { EmfConverter } from './emfConverter.js';

export const DocxImporter = {
  /**
   * Importa um arquivo Word (.docx) e extrai todas as questões cadastradas.
   * @param {File|Blob|ArrayBuffer|Buffer} docxData - Arquivo ou buffer do .docx
   * @param {number} startingIndex - Índice inicial para numeração das questões
   * @returns {Promise<{ questions: Array, title?: string }>}
   */
  async importDocx(docxData, startingIndex = 1) {
    const JSZipLib = (typeof window !== 'undefined' && window.JSZip) ||
                     (typeof JSZip !== 'undefined' && JSZip) ||
                     (typeof global !== 'undefined' && global.JSZip);

    if (!JSZipLib) {
      throw new Error('Biblioteca JSZip não está disponível no ambiente.');
    }

    Logger.info('Lendo estrutura do arquivo Word (.docx)...');
    const zip = await new JSZipLib().loadAsync(docxData);

    if (!zip.files['word/document.xml']) {
      throw new Error('Arquivo Word inválido: "word/document.xml" não foi encontrado no arquivo .docx.');
    }

    // 1. Extrai mapa de mídias/imagens (Relationships -> Base64 Data URLs)
    const mediaMap = await this.extractMediaMap(zip);

    // 2. Extrai o conteúdo XML do documento
    const docXml = await zip.files['word/document.xml'].async('text');

    // 3. Converte a árvore OpenXML em blocos HTML
    const htmlBlocks = this.convertOpenXmlToHtmlBlocks(docXml, mediaMap);

    // 4. Extrai o título do documento se presente nos primeiros blocos
    const docTitle = this.detectDocumentTitle(htmlBlocks);

    // 5. Segmenta os blocos em questões individuais (preservando contexto de seção Discursiva/Objetiva)
    const questionItems = this.segmentQuestionsWithMeta(htmlBlocks);
    if (questionItems.length === 0) {
      throw new Error('Nenhuma questão identificada no documento Word. Certifique-se de que as questões iniciam com "Questão 1", "Questão 2", etc.');
    }

    Logger.info(`Foram identificadas ${questionItems.length} questões no arquivo Word.`);

    // 6. Analisa cada questão com o QuestionParser
    const questions = [];
    for (let i = 0; i < questionItems.length; i++) {
      const { html: qHtml, sectionType } = questionItems[i];
      const qNumber = startingIndex + questions.length;

      const parsed = QuestionParser.parse(qHtml, qNumber, { sectionType });
      if (parsed) {
        questions.push(parsed);
        const typeLabel = parsed.type === 'multiple_choice' ? 'Objetiva' : 'Discursiva';
        Logger.info(`[Importada do Word] #${parsed.id} "${parsed.title}" [${typeLabel}]`);
      } else {
        Logger.warn(`Não foi possível analisar a questão #${qNumber} do Word.`);
      }
    }

    Logger.success(`${questions.length} questões importadas com sucesso do documento Word!`);
    return {
      questions,
      title: docTitle
    };
  },

  /**
   * Extrai o mapa de relacionamentos de mídias e converte imagens em Base64 Data URLs.
   * @param {Object} zip
   * @returns {Promise<Object>} Mapa [rId => data:image/...;base64,...]
   */
  async extractMediaMap(zip) {
    const mediaMap = {};
    const relsPath = 'word/_rels/document.xml.rels';

    if (zip.files[relsPath]) {
      try {
        const relsXml = await zip.files[relsPath].async('text');
        const relRegex = /<Relationship[^>]*\bId=["']([^"']+)["'][^>]*\bTarget=["']([^"']+)["']/gi;
        let match;

        while ((match = relRegex.exec(relsXml)) !== null) {
          const rId = match[1];
          let target = match[2];

          // Se for hiperlink externo da web, armazena a URL diretamente
          if (/^https?:\/\/|^mailto:|^ftp:/i.test(target)) {
            mediaMap[rId] = target;
            continue;
          }

          // Corrige caminhos relativos de media
          if (target.startsWith('media/')) target = `word/${target}`;
          else if (!target.startsWith('word/') && zip.files[`word/${target}`]) target = `word/${target}`;

          const fileEntry = zip.files[target];
          if (fileEntry && !fileEntry.dir) {
            const ext = target.split('.').pop().toLowerCase();
            
            // Se for imagem EMF ou WMF, converte para SVG para renderização nativa em todos os navegadores
            if (ext === 'emf' || ext === 'wmf') {
              try {
                const rawBuffer = await fileEntry.async('uint8array');
                if (EmfConverter.isEmf(rawBuffer)) {
                  const svgXml = EmfConverter.toSvg(rawBuffer);
                  if (svgXml) {
                    const base64Svg = (typeof btoa !== 'undefined')
                      ? btoa(unescape(encodeURIComponent(svgXml)))
                      : Buffer.from(svgXml).toString('base64');
                    mediaMap[rId] = `data:image/svg+xml;base64,${base64Svg}`;
                    continue;
                  }
                }
              } catch (emfErr) {
                console.warn('Falha ao converter EMF para SVG:', emfErr);
              }
            }

            const base64Data = await fileEntry.async('base64');
            let mime = 'image/png';
            if (ext === 'jpg' || ext === 'jpeg') mime = 'image/jpeg';
            else if (ext === 'gif') mime = 'image/gif';
            else if (ext === 'svg') mime = 'image/svg+xml';
            else if (ext === 'webp') mime = 'image/webp';

            mediaMap[rId] = `data:${mime};base64,${base64Data}`;
          }
        }
      } catch (err) {
        console.warn('Erro ao processar relacionamentos de imagens do Word:', err);
      }
    }

    return mediaMap;
  },

  /**
   * Converte o XML OpenXML do Word (<w:p>, <w:tbl>) em uma lista sequencial de blocos HTML.
   * @param {string} docXml
   * @param {Object} mediaMap
   * @returns {Array<string>} Lista de blocos HTML
   */
  convertOpenXmlToHtmlBlocks(docXml, mediaMap = {}) {
    const blocks = [];

    // Captura parágrafos (<w:p>) e tabelas (<w:tbl>) no corpo (<w:body>)
    const bodyMatch = docXml.match(/<w:body[\s>]([\s\S]*?)<\/w:body>/i);
    const bodyContent = bodyMatch ? bodyMatch[1] : docXml;

    const blockRegex = /<w:p[\s>][\s\S]*?<\/w:p>|<w:tbl[\s>][\s\S]*?<\/w:tbl>/gi;
    let match;

    while ((match = blockRegex.exec(bodyContent)) !== null) {
      const xmlChunk = match[0];
      if (xmlChunk.startsWith('<w:tbl')) {
        const tableHtml = this.parseTable(xmlChunk, mediaMap);
        if (tableHtml) blocks.push(tableHtml);
      } else {
        const paragraphHtml = this.parseParagraph(xmlChunk, mediaMap);
        if (paragraphHtml) blocks.push(paragraphHtml);
      }
    }

    return blocks;
  },

  /**
   * Converte um parágrafo (<w:p>) OpenXML em HTML formatado.
   * @param {string} pXml
   * @param {Object} mediaMap
   * @returns {string}
   */
  parseParagraph(pXml, mediaMap = {}) {
    let pContent = '';

    // Varre runs (<w:r>), equações (<m:oMathPara>, <m:oMath>), links (<w:hyperlink>), quebras (<w:br/>), desenhos (<w:drawing>) e VML (<w:pict>)
    const runRegex = /<m:oMathPara[\s>][\s\S]*?<\/m:oMathPara>|<m:oMath[\s>][\s\S]*?<\/m:oMath>|<w:hyperlink[\s>][\s\S]*?<\/w:hyperlink>|<w:r[\s>][\s\S]*?<\/w:r>|<w:drawing[\s>][\s\S]*?<\/w:drawing>|<w:pict[\s>][\s\S]*?<\/w:pict>|<w:br(?:\s[^>]*)?\/>/gi;
    let match;

    while ((match = runRegex.exec(pXml)) !== null) {
      const chunk = match[0];

      if (chunk.startsWith('<w:br')) {
        pContent += '<br />';
        continue;
      }

      if (chunk.startsWith('<m:oMath')) {
        const isDisplay = chunk.startsWith('<m:oMathPara');
        const mathHtml = OmmlConverter.toHtml(chunk, isDisplay);
        if (mathHtml) {
          const plainSoFar = pContent.replace(/<[^>]+>/g, '');
          const needsSpace = plainSoFar.length > 0 && !/[\s(\[{]$/.test(plainSoFar);
          pContent += (needsSpace ? ' ' : '') + mathHtml;
        }
        continue;
      }

      if (chunk.startsWith('<w:hyperlink')) {
        const hIdMatch = chunk.match(/r:id=["']([^"']+)["']/i);
        const url = hIdMatch && mediaMap[hIdMatch[1]] ? mediaMap[hIdMatch[1]] : '';
        const innerTextHtml = this.parseRunChunk(chunk, mediaMap);
        if (innerTextHtml) {
          pContent += url ? `<a href="${url}" target="_blank" rel="noopener noreferrer">${innerTextHtml}</a>` : innerTextHtml;
        }
        continue;
      }

      const runHtml = this.parseRunChunk(chunk, mediaMap);
      if (runHtml) {
        const endsWithMath = /class="qti-math[\s\S]*<\/span>$/.test(pContent);
        const runPlain = runHtml.replace(/<[^>]+>/g, '');
        if (endsWithMath && runPlain && !/^[\s.,;:!?)\]}'"–—-]/.test(runPlain)) {
          pContent += ' ' + runHtml;
        } else {
          pContent += runHtml;
        }
      }
    }

    const trimmed = pContent.trim();
    if (!trimmed) return '';

    const withPlainMath = this.convertPlainMathExpressions(trimmed);
    return `<p>${withPlainMath}</p>`;
  },

  /**
   * Detecta expressões matemáticas digitadas como texto comum no Word (fora de <m:oMath>)
   * contendo símbolos matemáticos Unicode inequívocos (ex: ∩, ∪, ∅, ≠, ≤, ≥, ⊆, Δ, δ, ⌈, ⌊, ∘)
   * e as converte em fórmulas semânticas <span class="qti-math">...</span> com KaTeX.
   * @param {string} html
   * @returns {string}
   */
  convertPlainMathExpressions(html) {
    if (!html) return '';
    const triggerRegex = /[∩∪∅∈∉⊂⊆⊃⊇≠≤≥≈±∓∞∀∃¬∧∨⇒⇐⇔⟹⟸⟺∘⌈⌉⌊⌋∑∏∫√Δδλμπαβγθσω]/;
    if (!triggerRegex.test(html)) return html;

    // 1. Protege fórmulas .qti-math já existentes e tags de mídia/link
    const protectedBlocks = [];
    let working = '';
    let i = 0;
    while (i < html.length) {
      const m1 = html.indexOf('<span class="qti-math', i);
      const m2 = html.indexOf("<span class='qti-math", i);
      let startIdx = -1;
      if (m1 !== -1 && m2 !== -1) startIdx = Math.min(m1, m2);
      else if (m1 !== -1) startIdx = m1;
      else if (m2 !== -1) startIdx = m2;

      if (startIdx === -1) {
        working += html.substring(i);
        break;
      }

      working += html.substring(i, startIdx);
      let depth = 0;
      let pos = startIdx;
      let endPos = -1;
      while (pos < html.length) {
        const openSpan = html.indexOf('<span', pos);
        const closeSpan = html.indexOf('</span>', pos);
        if (closeSpan === -1) break;
        if (openSpan !== -1 && openSpan < closeSpan) {
          depth++;
          pos = openSpan + 5;
        } else {
          depth--;
          pos = closeSpan + 7;
          if (depth === 0) {
            endPos = pos;
            break;
          }
        }
      }

      if (endPos !== -1) {
        const token = `__PLAIN_MATH_KEEP_${protectedBlocks.length}__`;
        protectedBlocks.push(html.substring(startIdx, endPos));
        working += token;
        i = endPos;
      } else {
        working += html.substring(startIdx, startIdx + 5);
        i = startIdx + 5;
      }
    }

    // Mescla tags de formatação adjacentes (ex: <strong>A </strong><strong>∩ B</strong>)
    working = working.replace(/<\/(strong|em|u|s)>(\s*)<\1>/gi, (m, tag, sp) => sp || '');

    // Protege tags que não são sub/sup (a, img, iframe, video, strong, em, br...)
    const tagTokens = [];
    working = working.replace(/<(?!\/?(?:sub|sup)>)[^>]+>/gi, (tag) => {
      const token = `__PLAIN_TAG_${tagTokens.length}__`;
      tagTokens.push(tag);
      return token;
    });

    const subSup = '(?:<(?:sub|sup)>[A-Za-z0-9,+\\-−]+<\\/(?:sub|sup)>)';
    const ident = `(?:[Δδλμπαβγθσω]|[A-Za-z](?:\\d|${subSup})*)`;
    const innerParenChars = `(?:[A-Za-z0-9,\\s∩∪∅∈∉⊂⊆⊃⊇≠≤≥≈±∓×·−+\\-∘Δδλμπαβγθσω]|${subSup})+`;
    const funcCall = `${ident}(?:\\(${innerParenChars}\\))?`;
    const braceSet = '\\{[^{}<>]+\\}';
    const parenGroup = `\\(${innerParenChars}\\)`;
    const ceilFloorGroup = '[⌈⌊][^⌉⌋<>]+[⌉⌋]';
    const numberAtom = '[−-]?\\d+(?:[.,]\\d+)?';
    const constSym = '[∅∞]';
    const atom = `(?:${braceSet}|${ceilFloorGroup}|${parenGroup}|${funcCall}|${numberAtom}|${constSym})`;
    const op = '(?:&lt;=|&gt;=|&lt;|&gt;|[∩∪∈∉⊂⊆⊃⊇≠≤≥≈±∓×÷·−+\\-=<>∘⇒⇐⇔⟹⟸⟺])';

    const exprRegex = new RegExp(
      `(?<![A-Za-zÀ-ÿ0-9_])(${atom}(?:\\s*${op}\\s*${atom})+)(?![A-Za-zÀ-ÿ0-9_])`,
      'g'
    );

    working = working.replace(exprRegex, (match) => {
      if (!triggerRegex.test(match)) return match;
      // Garante que não capturou palavras em português com acento ou texto longo
      const plainCheck = match.replace(/<\/?(?:sub|sup)>/gi, '');
      if (/[À-ÿ]/.test(plainCheck)) return match;
      if (/\b[A-Za-z]{4,}\b/.test(plainCheck)) return match;

      const withSubSup = match
        .replace(/<sub>([\s\S]*?)<\/sub>/gi, '_{$1}')
        .replace(/<sup>([\s\S]*?)<\/sup>/gi, '^{$1}');

      // Preserva grupos _{...} e ^{...} enquanto limpa símbolos matemáticos e escapa chaves literais
      const scriptTokens = [];
      const tempScripts = withSubSup.replace(/([_^])\{([^{}]+)\}/g, (m, kind, inner) => {
        const tok = `__SCR_${scriptTokens.length}__`;
        scriptTokens.push(`${kind}{${OmmlConverter.cleanMathText(inner).trim()}}`);
        return tok;
      });

      let latex = OmmlConverter.cleanMathText(tempScripts);
      scriptTokens.forEach((st, idx) => {
        latex = latex.replaceAll(`__SCR_${idx}__`, st);
      });
      latex = OmmlConverter.postProcessLatex(latex);
      if (!latex) return match;

      const rendered = LatexHelper.renderFormula(latex, false);
      return `<span class="qti-math" data-latex="${latex.replace(/"/g, '&quot;')}" data-display="false" contenteditable="false" title="Clique duas vezes para editar a fórmula (LaTeX)">${rendered}</span>`;
    });

    // Restaura tags HTML e blocos .qti-math protegidos
    tagTokens.forEach((t, idx) => {
      working = working.replaceAll(`__PLAIN_TAG_${idx}__`, t);
    });
    protectedBlocks.forEach((b, idx) => {
      working = working.replaceAll(`__PLAIN_MATH_KEEP_${idx}__`, b);
    });

    return working;
  },

  /**
   * Converte um fragmento de Run (<w:r>), desenho ou texto formatado em HTML.
   * @param {string} chunk
   * @param {Object} mediaMap
   * @returns {string}
   */
  parseRunChunk(chunk, mediaMap = {}) {
    let result = '';

    // Verifica imagens embutidas (DrawingML ou VML) dentro ou fora de <w:r>
    const blipMatch = chunk.match(/r:embed=["']([^"']+)["']|r:id=["']([^"']+)["']|o:relid=["']([^"']+)["']/i);
    if (blipMatch) {
      const rId = blipMatch[1] || blipMatch[2] || blipMatch[3];
      if (rId && mediaMap[rId]) {
        const dimStyle = 'max-width: 100%; height: auto;';
        result += `<img src="${mediaMap[rId]}" style="${dimStyle}" />`;
      }
    }

    // Verifica Web Video embutido no Word (<wp15:webVideoPr embeddedHtml="..."> ou similar)
    const webVideoMatch = chunk.match(/<wp15:webVideoPr[^>]*embeddedHtml=["']([^"']+)["']/i) ||
                          chunk.match(/<wp14:webVideoPr[^>]*embeddedHtml=["']([^"']+)["']/i) ||
                          chunk.match(/embeddedHtml=["']([^"']+)["']/i);
    if (webVideoMatch) {
      let decodedHtml = webVideoMatch[1]
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'")
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&amp;/g, '&');
      result += decodedHtml;
    }

    // Verifica arquivos ou links de vídeo (<a:videoFile r:link="...">)
    const videoFileMatch = chunk.match(/<a:videoFile[^>]*r:link=["']([^"']+)["']/i) ||
                           chunk.match(/<a:quickTimeFile[^>]*r:link=["']([^"']+)["']/i);
    if (videoFileMatch && mediaMap[videoFileMatch[1]]) {
      const videoUrl = mediaMap[videoFileMatch[1]];
      if (/^https?:\/\/|^\/\//i.test(videoUrl)) {
        result += `<iframe src="${videoUrl}" width="560" height="315" style="max-width: 100%; border: 0;" allowfullscreen="allowfullscreen"></iframe>`;
      } else {
        result += `<video controls="controls" style="max-width: 100%;"><source src="${videoUrl}" /></video>`;
      }
    }

    // Verifica Formas e Vetores de Desenho (DrawingML / VML) - Setas, Linhas, Caixas
    if (!blipMatch && (chunk.includes('<w:drawing') || chunk.includes('<w:pict') || chunk.includes('<mc:AlternateContent') || chunk.includes('<wps:wsp>'))) {
      if (/prst=["'](?:rightArrow|leftRightArrow|leftArrow|upArrow|downArrow|stripedRightArrow|notchedRightArrow|curvedRightArrow)["']/i.test(chunk) ||
          /<a:headEnd[^>]*type=["'](?:arrow|triangle|stealth|oval|diamond)["']/i.test(chunk) ||
          /<a:tailEnd[^>]*type=["'](?:arrow|triangle|stealth|oval|diamond)["']/i.test(chunk) ||
          /<v:stroke[^>]*endarrow=["'](?:classic|block|diamond|open|oval|narrow)["']/i.test(chunk) ||
          /<v:shape[^>]*type=["'][^"']*(?:arrow|line)[^"']*["']/i.test(chunk) ||
          /<v:line[^>]*>/i.test(chunk)) {
        result += ' ⟶ ';
      }

      const txbxMatches = chunk.match(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/gi);
      if (txbxMatches) {
        for (const tm of txbxMatches) {
          result += tm.replace(/<[^>]+>/g, '');
        }
      }
    }

    // Run de texto <w:t>
    const tMatches = chunk.match(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/gi);
    if (tMatches) {
      let runText = '';
      for (const tMatch of tMatches) {
        const innerText = tMatch.replace(/<[^>]+>/g, '');
        runText += innerText;
      }

      if (runText) {
        let formatted = runText;

        // Aplica estilos de caractere
        const hasBold = /<w:b(?:\s|\/|>)/i.test(chunk) && !/<w:b\s+w:val=["'](?:0|false|none)["']/i.test(chunk);
        const hasItalic = /<w:i(?:\s|\/|>)/i.test(chunk) && !/<w:i\s+w:val=["'](?:0|false|none)["']/i.test(chunk);
        const hasUnderline = /<w:u\s+[^>]*w:val=["'](?!none)/i.test(chunk);
        const hasStrike = /<w:strike(?:\s|\/|>)/i.test(chunk);
        const isSup = /<w:vertAlign\s+[^>]*w:val=["']superscript["']/i.test(chunk);
        const isSub = /<w:vertAlign\s+[^>]*w:val=["']subscript["']/i.test(chunk);

        if (hasBold) formatted = `<strong>${formatted}</strong>`;
        if (hasItalic) formatted = `<em>${formatted}</em>`;
        if (hasUnderline) formatted = `<u>${formatted}</u>`;
        if (hasStrike) formatted = `<s>${formatted}</s>`;
        if (isSup) formatted = `<sup>${formatted}</sup>`;
        if (isSub) formatted = `<sub>${formatted}</sub>`;

        result += formatted;
      }
    }

    return result;
  },

  /**
   * Converte uma tabela (<w:tbl>) OpenXML em <table> HTML.
   * @param {string} tblXml
   * @param {Object} mediaMap
   * @returns {string}
   */
  parseTable(tblXml, mediaMap = {}) {
    let rowsHtml = '';
    const trRegex = /<w:tr[\s>][\s\S]*?<\/w:tr>/gi;
    let trMatch;

    while ((trMatch = trRegex.exec(tblXml)) !== null) {
      let cellsHtml = '';
      const tcRegex = /<w:tc[\s>][\s\S]*?<\/w:tc>/gi;
      let tcMatch;

      while ((tcMatch = tcRegex.exec(trMatch[0])) !== null) {
        const pRegex = /<w:p[\s>][\s\S]*?<\/w:p>/gi;
        let cellText = '';
        let pMatch;
        while ((pMatch = pRegex.exec(tcMatch[0])) !== null) {
          const parsedP = this.parseParagraph(pMatch[0], mediaMap);
          if (parsedP) {
            cellText += (cellText ? ' ' : '') + parsedP.replace(/^<p>([\s\S]*)<\/p>$/i, '$1');
          }
        }
        cellsHtml += `<td style="border: 1px solid #ccc; padding: 6px 10px;">${cellText || '&nbsp;'}</td>`;
      }

      if (cellsHtml) {
        rowsHtml += `<tr>${cellsHtml}</tr>\n`;
      }
    }

    if (!rowsHtml) return '';
    return `<table style="width: 100%; border-collapse: collapse; margin: 10px 0;">\n<tbody>\n${rowsHtml}</tbody>\n</table>`;
  },

  /**
   * Detecta o título principal do documento caso esteja no início do Word.
   * @param {Array<string>} blocks
   * @returns {string|null}
   */
  detectDocumentTitle(blocks) {
    if (!blocks || blocks.length === 0) return null;

    for (let i = 0; i < Math.min(blocks.length, 3); i++) {
      const text = blocks[i].replace(/<[^>]+>/g, '').trim();
      if (!text) continue;
      // Se encontrar uma questão logo no início, não há título geral antes das questões
      if (/^Quest[ãa]o\s*\d+/i.test(text)) {
        return null;
      }
      // Ignora divisores de seção (Parte I, Questões Discursivas, Questões Objetivas)
      if (/^Parte\s+[I|V|X]+/i.test(text) ||
          /^(?:quest[õo]es\s+)?(?:discursivas?|dissertativas?|objetivas?|de\s+m[úu]ltipla\s+escolha)\s*:?$/i.test(text)) {
        continue;
      }
      // Se for um título curto (não um parágrafo longo de enunciado)
      if (text.length < 100) {
        return text;
      }
    }

    return null;
  },

  /**
   * Agrupa a sequência de blocos HTML em questões individuais separadas por "Questão X",
   * detectando também divisores de seção ("Questões Discursivas" / "Questões Objetivas").
   * @param {Array<string>} blocks
   * @returns {Array<{ html: string, sectionType: 'discursive'|'multiple_choice'|null }>}
   */
  segmentQuestionsWithMeta(blocks) {
    const questionItems = [];
    let currentChunk = [];
    let currentSectionType = null;
    let chunkSectionType = null;

    const discursiveHeaderRegex = /^(?:parte\s+[ivx]+\s*[-–—:]\s*)?(?:quest[õo]es\s+)?(?:discursivas?|dissertativas?|abertas?)\s*:?$/i;
    const objectiveHeaderRegex = /^(?:parte\s+[ivx]+\s*[-–—:]\s*)?(?:quest[õo]es\s+)?(?:objetivas?|de\s+m[úu]ltipla\s+escolha|fechadas?)\s*:?$/i;
    const genericSectionRegex = /^(?:parte\s+[ivx]+|banco\s+de\s+quest[õo]es)\b/i;

    for (let i = 0; i < blocks.length; i++) {
      const block = blocks[i];
      const plainText = block.replace(/<[^>]+>/g, '').trim();

      // Verifica divisores de seção explícitos (Discursivas vs Objetivas)
      if (discursiveHeaderRegex.test(plainText)) {
        if (currentChunk.length > 0) {
          questionItems.push({ html: currentChunk.join('\n'), sectionType: chunkSectionType });
          currentChunk = [];
        }
        currentSectionType = 'discursive';
        continue;
      }

      if (objectiveHeaderRegex.test(plainText)) {
        if (currentChunk.length > 0) {
          questionItems.push({ html: currentChunk.join('\n'), sectionType: chunkSectionType });
          currentChunk = [];
        }
        currentSectionType = 'multiple_choice';
        continue;
      }

      // Verifica se é outro divisor de seção/cabeçalho geral
      if (genericSectionRegex.test(plainText)) {
        if (currentChunk.length > 0) {
          questionItems.push({ html: currentChunk.join('\n'), sectionType: chunkSectionType });
          currentChunk = [];
        }
        if (/discursiv|dissertativ/i.test(plainText)) {
          currentSectionType = 'discursive';
        } else if (/objetiv|m[úu]ltipla\s+escolha/i.test(plainText)) {
          currentSectionType = 'multiple_choice';
        }
        continue;
      }

      // Verifica se é o início de uma nova questão (ex: "Questão 1", "Questão 2 - Roteiro 1", "Questão 1: Considere...")
      if (/^Quest[ãa]o\s*\d+/i.test(plainText)) {
        if (currentChunk.length > 0) {
          questionItems.push({ html: currentChunk.join('\n'), sectionType: chunkSectionType });
          currentChunk = [];
        }
        chunkSectionType = currentSectionType;
      }

      if (currentChunk.length > 0 || /^Quest[ãa]o\s*\d+/i.test(plainText)) {
        currentChunk.push(block);
      }
    }

    if (currentChunk.length > 0) {
      questionItems.push({ html: currentChunk.join('\n'), sectionType: chunkSectionType });
    }

    return questionItems;
  },

  /**
   * Agrupa a sequência de blocos HTML em questões individuais separadas por "Questão X".
   * @param {Array<string>} blocks
   * @returns {Array<string>}
   */
  segmentQuestions(blocks) {
    return this.segmentQuestionsWithMeta(blocks).map(item => item.html);
  }
};
