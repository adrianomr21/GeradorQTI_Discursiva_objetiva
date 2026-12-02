import { Logger } from '../logger.js';
import { XmlHelpers } from './xmlHelpers.js';
import { ItemBuilder } from './itemBuilder.js';
import { TestBuilder } from './testBuilder.js';
import { ManifestBuilder } from './manifestBuilder.js';
import { AssetManager } from '../editor/assetManager.js';

export const ZipBuilder = {
  /**
   * Converte todos os blocos <span class="qti-math">...</span> de um fragmento HTML
   * em imagens PNG (Data URLs) usando html2canvas, garantindo 100% de fidelidade visual
   * em sistemas legados (ex: Avalia PRO legado) com banco de dados Latin-1.
   * @param {string} html
   * @param {Map<string, { dataUrl: string, width: number, isDisplay: boolean }>} cache
   * @returns {Promise<{ html: string, convertedCount: number }>}
   */
  async convertMathSpansToImages(html, cache = new Map()) {
    if (!html || !html.includes('qti-math')) {
      return { html: html || '', convertedCount: 0 };
    }
    if (typeof document === 'undefined' || typeof window === 'undefined' || typeof window.html2canvas !== 'function') {
      return { html, convertedCount: 0 };
    }

    // Garante que as fontes locais do KaTeX (lib/katex/fonts) já estejam carregadas antes de desenhar no canvas
    if (document.fonts && document.fonts.ready) {
      await document.fonts.ready;
    }

    let result = '';
    let i = 0;
    let convertedCount = 0;

    while (i < html.length) {
      const idx1 = html.indexOf('<span class="qti-math', i);
      const idx2 = html.indexOf("<span class='qti-math", i);
      let startIdx = -1;
      if (idx1 !== -1 && idx2 !== -1) startIdx = Math.min(idx1, idx2);
      else if (idx1 !== -1) startIdx = idx1;
      else if (idx2 !== -1) startIdx = idx2;

      if (startIdx === -1) {
        result += html.substring(i);
        break;
      }

      result += html.substring(i, startIdx);

      // Localiza o fechamento balanceado do <span>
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

      if (endPos === -1) {
        result += html.substring(startIdx, startIdx + 5);
        i = startIdx + 5;
        continue;
      }

      const fullSpan = html.substring(startIdx, endPos);
      const openTagEnd = fullSpan.indexOf('>');
      const openTag = openTagEnd !== -1 ? fullSpan.substring(0, openTagEnd + 1) : '';
      const innerHtml = openTagEnd !== -1 ? fullSpan.substring(openTagEnd + 1, fullSpan.length - 7) : '';
      const isDisplay = /data-display=["']true["']/i.test(openTag) || /\bqti-math-display\b/i.test(openTag);
      const latexMatch = openTag.match(/data-latex=["']([^"']*)["']/i);
      const cacheKey = `${latexMatch ? latexMatch[1] : innerHtml}|${isDisplay ? '1' : '0'}`;

      let renderedImg = cache.get(cacheKey);
      if (!renderedImg) {
        const host = document.createElement('div');
        host.style.position = 'fixed';
        host.style.left = '-99999px';
        host.style.top = '0';
        host.style.background = '#ffffff';
        host.style.color = '#0f172a';
        host.style.padding = isDisplay ? '6px 10px' : '2px 4px';
        host.style.display = 'inline-block';
        host.style.fontSize = '16px';
        host.style.lineHeight = '1.35';
        host.style.zIndex = '-1';
        host.innerHTML = innerHtml;
        // Remove camada oculta .katex-mathml no clone temporário para evitar renderização duplicada pelo html2canvas
        host.querySelectorAll('.katex-mathml').forEach(el => el.remove());
        document.body.appendChild(host);

        try {
          const canvas = await window.html2canvas(host, {
            scale: 2,
            backgroundColor: '#ffffff',
            logging: false,
            useCORS: true
          });
          const dataUrl = canvas.toDataURL('image/png');
          const width = Math.max(Math.round(canvas.width / 2), 12);
          renderedImg = { dataUrl, width, isDisplay };
          cache.set(cacheKey, renderedImg);
        } catch (err) {
          Logger.warn(`Falha ao rasterizar fórmula para imagem PNG: ${err.message}`);
          renderedImg = null;
        } finally {
          if (host.parentNode) host.parentNode.removeChild(host);
        }
      }

      if (renderedImg && renderedImg.dataUrl) {
        const imgStyle = isDisplay
          ? `display: block; margin: 8px auto; width: ${renderedImg.width}px; max-width: 100%; height: auto;`
          : `display: inline-block; vertical-align: middle; width: ${renderedImg.width}px; max-width: 100%; height: auto;`;
        result += `<img src="${renderedImg.dataUrl}" alt="Formula" style="${imgStyle}" />`;
        convertedCount++;
      } else {
        result += fullSpan;
      }

      i = endPos;
    }

    return { html: result, convertedCount };
  },

  /**
   * Constrói e dispara o download do pacote QTI 2.1 em .zip.
   * @param {Array} questions - Lista de questões cadastradas
   * @param {string} title - Título da atividade / pool
   * @param {Object} [options] - Opções de exportação ({ convertMathToImages?: boolean })
   * @returns {Promise<boolean>} Sucesso da operação
   */
  async generatePackage(questions, title = 'Atividade Avaliativa', options = {}) {
    if (!questions || questions.length === 0) {
      Logger.error('Não há questões para gerar o pacote QTI.');
      return false;
    }

    if (typeof JSZip === 'undefined' && typeof window.JSZip === 'undefined') {
      Logger.error('Biblioteca JSZip não encontrada no navegador.');
      return false;
    }

    const JSZipLib = window.JSZip || JSZip;
    const zip = new JSZipLib();
    const convertMathToImages = Boolean(options && options.convertMathToImages);

    Logger.info(`Iniciando geração do pacote QTI 2.1 para "${title}" (${questions.length} questões)${convertMathToImages ? ' [Modo Avalia PRO Legado: equações em PNG]' : ''}...`);

    try {
      // 1. Processa mídias e imagens embutidas em cada questão
      const itemAssets = [];
      const mathImgCache = new Map();
      let totalMathConverted = 0;
      const processedQuestions = [];

      for (let index = 0; index < questions.length; index++) {
        const q = questions[index];
        const itemNumber = index + 1;
        const currentAssets = [];

        // Clona a questão para não alterar o estado original da tela
        const qClone = JSON.parse(JSON.stringify(q));

        // Se o Modo Avalia PRO [Legado] estiver ativo, rasteriza fórmulas .qti-math para PNG antes do empacotamento
        if (convertMathToImages) {
          const pConv = await this.convertMathSpansToImages(qClone.prompt, mathImgCache);
          qClone.prompt = pConv.html;
          totalMathConverted += pConv.convertedCount;

          if (qClone.options && Array.isArray(qClone.options)) {
            for (const opt of qClone.options) {
              const oConv = await this.convertMathSpansToImages(opt.text, mathImgCache);
              opt.text = oConv.html;
              totalMathConverted += oConv.convertedCount;
            }
          }

          if (qClone.modelAnswer) {
            const mConv = await this.convertMathSpansToImages(qClone.modelAnswer, mathImgCache);
            qClone.modelAnswer = mConv.html;
            totalMathConverted += mConv.convertedCount;
          }

          if (qClone.feedback) {
            const fConv = await this.convertMathSpansToImages(qClone.feedback, mathImgCache);
            qClone.feedback = fConv.html;
            totalMathConverted += fConv.convertedCount;
          }
        }

        // Processa imagens no Enunciado
        const promptRes = AssetManager.processImages(qClone.prompt, itemNumber);
        qClone.prompt = promptRes.processedHtml;
        currentAssets.push(...promptRes.assets);

        // Processa imagens nas Alternativas
        if (qClone.options && Array.isArray(qClone.options)) {
          qClone.options.forEach((opt, optIdx) => {
            const optRes = AssetManager.processImages(opt.text, `${itemNumber}_opt_${optIdx + 1}`);
            opt.text = optRes.processedHtml;
            currentAssets.push(...optRes.assets);
          });
        }

        // Processa imagens no Padrão de Resposta
        if (qClone.modelAnswer) {
          const modelRes = AssetManager.processImages(qClone.modelAnswer, `${itemNumber}_model`);
          qClone.modelAnswer = modelRes.processedHtml;
          currentAssets.push(...modelRes.assets);
        }

        // Processa imagens no Feedback
        if (qClone.feedback) {
          const fbRes = AssetManager.processImages(qClone.feedback, `${itemNumber}_fb`);
          qClone.feedback = fbRes.processedHtml;
          currentAssets.push(...fbRes.assets);
        }

        // Adiciona as imagens no ZIP
        currentAssets.forEach(asset => {
          Logger.info(`Adicionando mídia ao pacote: ${asset.filename}`);
          zip.file(asset.filename, asset.data);
        });

        itemAssets.push({
          itemIndex: itemNumber,
          assets: currentAssets
        });

        processedQuestions.push(qClone);
      }

      if (convertMathToImages && totalMathConverted > 0) {
        Logger.success(`${totalMathConverted} equações convertidas em imagens PNG (${mathImgCache.size} únicas) para compatibilidade com Avalia PRO legado.`);
      }

      // 2. Gera e adiciona o imsmanifest.xml na raiz
      Logger.info('Criando imsmanifest.xml...');
      const manifestXml = ManifestBuilder.build(processedQuestions.length, itemAssets);
      zip.file('imsmanifest.xml', manifestXml);

      // 3. Cria a pasta csfiles/home_dir/
      zip.folder('csfiles').folder('home_dir');

      // 4. Cria a pasta qti21/
      const qtiFolder = zip.folder('qti21');

      // 5. Gera e adiciona o question_bank00001.xml
      Logger.info('Criando qti21/question_bank00001.xml...');
      const testXml = TestBuilder.build(title, processedQuestions.length);
      qtiFolder.file('question_bank00001.xml', testXml);

      // 6. Gera cada arquivo assessmentItemXXXXX.xml
      processedQuestions.forEach((q, index) => {
        const itemNumber = index + 1;
        const itemId = XmlHelpers.formatItemIdentifier(itemNumber);
        const fileName = `${itemId}.xml`;

        Logger.info(`Gerando qti21/${fileName} [Tipo: ${q.type}]...`);
        const itemXml = ItemBuilder.build(q, itemNumber);
        qtiFolder.file(fileName, itemXml);
      });

      // 6. Compacta em formato Blob
      Logger.info('Compactando arquivos no pacote .zip...');
      const blob = await zip.generateAsync({
        type: 'blob',
        compression: 'DEFLATE',
        compressionOptions: { level: 6 }
      });

      // 7. Dispara o download automático no navegador
      const sanitizedName = title.replace(/[^a-zA-Z0-9_\-]/g, '_');
      const filename = `${sanitizedName}.zip`;

      const downloadUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = downloadUrl;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(downloadUrl);

      Logger.success(`Pacote "${filename}" gerado e baixado com sucesso! (${(blob.size / 1024).toFixed(2)} KB)`);
      return true;

    } catch (err) {
      Logger.error(`Erro ao empacotar o arquivo QTI: ${err.message}`);
      console.error(err);
      return false;
    }
  }
};
