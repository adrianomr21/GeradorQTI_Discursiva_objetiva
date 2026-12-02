import { describe, it } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import { createRequire } from 'module';
import { DocxImporter } from '../js/docx/docxImporter.js';

// Carrega JSZip no ambiente Node
const require = createRequire(import.meta.url);
require('../lib/jszip.min.js');

describe('DocxImporter Module', () => {
  it('deve converter parágrafo OpenXML com formatações ricas (negrito, itálico, sobrescrito)', () => {
    const pXml = `
      <w:p xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
        <w:r><w:t>Texto normal, </w:t></w:r>
        <w:r><w:rPr><w:b/></w:rPr><w:t>texto em negrito</w:t></w:r>
        <w:r><w:t> e </w:t></w:r>
        <w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:t>x2</w:t></w:r>
      </w:p>
    `;

    const html = DocxImporter.parseParagraph(pXml);
    assert.ok(html);
    assert.ok(html.includes('Texto normal,'));
    assert.ok(html.includes('<strong>texto em negrito</strong>'));
    assert.ok(html.includes('<sup>x2</sup>'));
  });

  it('deve converter tabela OpenXML (<w:tbl>) para <table> HTML', () => {
    const tblXml = `
      <w:tbl xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
        <w:tr>
          <w:tc><w:p><w:r><w:t>Coluna 1</w:t></w:r></w:p></w:tc>
          <w:tc><w:p><w:r><w:t>Coluna 2</w:t></w:r></w:p></w:tc>
        </w:tr>
        <w:tr>
          <w:tc><w:p><w:r><w:t>Dado A</w:t></w:r></w:p></w:tc>
          <w:tc><w:p><w:r><w:t>Dado B</w:t></w:r></w:p></w:tc>
        </w:tr>
      </w:tbl>
    `;

    const tableHtml = DocxImporter.parseTable(tblXml);
    assert.ok(tableHtml);
    assert.ok(tableHtml.includes('<table'));
    assert.ok(tableHtml.includes('Coluna 1'));
    assert.ok(tableHtml.includes('Dado B'));
  });

  it('deve importar com sucesso o banco completo de 20 questões do arquivo Word .docx real', async () => {
    const docxPath = 'ExemplosQti/Avaliacao_Final_IA_Gestao_R1aR6_feedback_geral_VALIDADO.docx';
    if (!fs.existsSync(docxPath)) return;

    const buffer = fs.readFileSync(docxPath);
    const result = await DocxImporter.importDocx(buffer, 1);

    assert.ok(result);
    assert.strictEqual(Array.isArray(result.questions), true);
    assert.strictEqual(result.questions.length, 20);

    // 15 primeiras são Objetivas
    for (let i = 0; i < 15; i++) {
      const q = result.questions[i];
      assert.strictEqual(q.type, 'multiple_choice');
      assert.strictEqual(q.options.length, 5);
      assert.ok(q.options.some(o => o.isCorrect), `Questão ${i + 1} deve ter alternativa correta`);
      assert.ok(q.feedback.length > 0, `Questão ${i + 1} deve conter feedback`);
    }

    // Últimas 5 são Dissertativas / Discursivas
    for (let i = 15; i < 20; i++) {
      const q = result.questions[i];
      assert.strictEqual(q.type, 'discursive');
      assert.ok(q.modelAnswer && q.modelAnswer.length > 0, `Questão ${i + 1} deve conter padrão de resposta`);
    }

    // Validação específica da Questão 1
    const q1 = result.questions[0];
    assert.ok(q1.prompt.includes('A Inteligência Artificial é mais bem descrita como'));
    assert.strictEqual(q1.options[0].isCorrect, true); // *A)
    assert.ok(q1.feedback.includes('campo da ciência da computação'));

    // Validação específica da Questão 16 (Dissertativa 1)
    const q16 = result.questions[15];
    assert.ok(q16.prompt.includes('abordagem simbólica'));
    assert.ok(q16.modelAnswer.includes('abordagem simbólica, o conhecimento é codificado'));
  });

  it('deve importar com sucesso banco de questões com fórmulas matemáticas OMML do Word (.docx)', async () => {
    const docxPath = 'ExemplosQti/REV Atividade Avaliativa objetiva online.docx';
    if (!fs.existsSync(docxPath)) return;

    const buffer = fs.readFileSync(docxPath);
    const result = await DocxImporter.importDocx(buffer, 1);

    assert.ok(result);
    assert.ok(result.questions.length > 0, 'Deve identificar questões no documento');
    
    // Validação da Questão 1 (Integral indefinida)
    const q1 = result.questions[0];
    assert.strictEqual(q1.type, 'multiple_choice');
    assert.strictEqual(q1.options.length, 5);
    assert.ok(q1.prompt.includes('qti-math'), 'Enunciado deve conter fórmula matemática');
    assert.ok(q1.options[1].isCorrect, 'Alternativa B deve ser a correta');
    assert.ok(q1.options[0].text.includes('qti-math'), 'Alternativa A deve conter fórmula matemática');
    assert.ok(q1.options[1].text.includes('qti-math'), 'Alternativa B deve conter fórmula matemática');

    // Validação da Questão 3 (Integral com termos múltiplos, frações e logaritmo)
    const q3 = result.questions[2];
    assert.strictEqual(q3.type, 'multiple_choice');
    assert.strictEqual(q3.options.length, 5);
    assert.strictEqual(q3.options[4].isCorrect, true, 'Alternativa E deve ser a correta na Questão 3');
    assert.ok(q3.prompt.includes('qti-math'), 'Enunciado da Questão 3 deve conter fórmula completa');
    assert.ok(q3.options[4].text.includes('32'), 'Alternativa E deve conter fração sobre 32');
    assert.ok(q3.feedback.includes('qti-math'), 'Feedback da Questão 3 deve conter fórmulas resolvidas');
  });

  it('deve importar com sucesso documento Word com imagens embutidas (Avaliativa 3.docx)', async () => {
    const docxPath = 'ExemplosQti/Avaliativa 3.docx';
    if (!fs.existsSync(docxPath)) return;

    const buffer = fs.readFileSync(docxPath);
    const result = await DocxImporter.importDocx(buffer, 1);

    assert.ok(result);
    assert.strictEqual(result.questions.length, 1);
    
    const q1 = result.questions[0];
    assert.strictEqual(q1.type, 'discursive');
    assert.ok(q1.prompt.includes('level design'));
    assert.ok(q1.prompt.includes('<img src="data:image/png;base64,'), 'Enunciado deve conter as imagens em Base64 extraídas');
    
    // Deve conter 2 imagens na questão
    const imgMatches = q1.prompt.match(/<img\s+[^>]*src="data:image\/[^"]+"/gi);
    assert.ok(imgMatches && imgMatches.length === 2, 'Deve conter exatamente 2 imagens embutidas');
  });

  it('deve importar com sucesso documento Word com imagens vetoriais EMF convertidas em SVG (Avaliativa Discursiva OnLine.docx)', async () => {
    const docxPath = 'ExemplosQti/Avaliativa Discursiva OnLine.docx';
    if (!fs.existsSync(docxPath)) return;

    const buffer = fs.readFileSync(docxPath);
    const result = await DocxImporter.importDocx(buffer, 1);

    assert.ok(result);
    assert.strictEqual(result.questions.length, 2, 'Deve importar 2 questões discursivas');
    
    const q1 = result.questions[0];
    assert.strictEqual(q1.type, 'discursive');
    assert.ok(q1.prompt.includes('função lucro'));
    assert.ok(q1.modelAnswer.includes('<img src="data:image/svg+xml;base64,'), 'Padrão de resposta da Questão 1 deve conter gráfico vetorial SVG');

    const q2 = result.questions[1];
    assert.strictEqual(q2.type, 'discursive');
    assert.ok(q2.prompt.includes('receita e de custo'));
    assert.ok(q2.modelAnswer.includes('<img src="data:image/svg+xml;base64,'), 'Padrão de resposta da Questão 2 deve conter gráfico vetorial SVG');
  });

  it('deve importar corretamente operadores lógicos, relacionais e aspas sem dupla conversão de entidades (data/Questoes_Av2.docx)', async () => {
    const docxPath = 'data/Questoes_Av2.docx';
    if (!fs.existsSync(docxPath)) return;

    const buffer = fs.readFileSync(docxPath);
    const result = await DocxImporter.importDocx(buffer, 1);

    assert.ok(result);
    assert.strictEqual(result.questions.length, 15);

    // Questão 2: deve conter operadores relacionais e lógicos limpos sem &amp;lt; ou &amp;gt; ou &amp;amp;
    const q2 = result.questions[1];
    assert.strictEqual(q2.title, 'Questão 2');
    const optB = q2.options.find(o => o.letter === 'b');
    const optC = q2.options.find(o => o.letter === 'c');
    const optD = q2.options.find(o => o.letter === 'd');
    assert.strictEqual(optB.text, '0&lt;=nota&lt;=0');
    assert.strictEqual(optC.text, 'nota&gt;=0 || nota&lt;=10');
    assert.strictEqual(optD.text, 'nota&gt;=0 &amp;&amp; nota&lt;=10');
    assert.ok(!q2.feedback.includes('&amp;amp;'));
    assert.ok(!q2.feedback.includes('&amp;gt;'));

    // Questão 3: total_a_pagar > 0
    const q3 = result.questions[2];
    const q3OptB = q3.options.find(o => o.letter === 'b');
    assert.strictEqual(q3OptB.text, 'total_a_pagar &gt; 0');
  });

  it('deve importar corretamente documento com seções Discursivas/Objetivas, subitens a)-d) discursivos, títulos com enunciado na mesma linha e equações inline/display', async () => {
    const docXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
      <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math">
        <w:body>
          <w:p><w:r><w:t>AVALIATIVA 3 – PRESENCIAL</w:t></w:r></w:p>
          <w:p><w:r><w:t>Questões Discursivas</w:t></w:r></w:p>
          <w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Questão 1:</w:t></w:r><w:r><w:t xml:space="preserve"> Considere os conjuntos:</w:t></w:r></w:p>
          <w:p>
            <m:oMathPara>
              <m:oMath>
                <m:eqArr>
                  <m:e><m:r><m:t>A=</m:t></m:r><m:d><m:dPr><m:begChr m:val="{"/><m:sepChr m:val=","/><m:endChr m:val="}"/></m:dPr><m:e><m:r><m:t>1</m:t></m:r></m:e><m:e><m:r><m:t>2</m:t></m:r></m:e><m:e><m:r><m:t>3</m:t></m:r></m:e><m:e><m:r><m:t>4</m:t></m:r></m:e></m:d></m:e>
                  <m:e><m:r><m:t>B=</m:t></m:r><m:d><m:dPr><m:begChr m:val="{"/><m:sepChr m:val=","/><m:endChr m:val="}"/></m:dPr><m:e><m:r><m:t>2</m:t></m:r></m:e><m:e><m:r><m:t>4</m:t></m:r></m:e><m:e><m:r><m:t>6</m:t></m:r></m:e><m:e><m:r><m:t>8</m:t></m:r></m:e></m:d></m:e>
                </m:eqArr>
              </m:oMath>
            </m:oMathPara>
          </w:p>
          <w:p><w:r><w:t xml:space="preserve">e a relação </w:t></w:r><m:oMath><m:r><m:t>R</m:t></m:r></m:oMath><w:r><w:t xml:space="preserve"> definida por:</w:t></w:r></w:p>
          <w:p>
            <m:oMathPara>
              <m:oMath>
                <m:r><m:t>R=</m:t></m:r>
                <m:d><m:dPr><m:begChr m:val="{"/><m:sepChr m:val=","/><m:endChr m:val="}"/></m:dPr>
                  <m:e><m:d><m:dPr><m:sepChr m:val=","/></m:dPr><m:e><m:r><m:t>1</m:t></m:r></m:e><m:e><m:r><m:t>2</m:t></m:r></m:e></m:d></m:e>
                  <m:e><m:d><m:dPr><m:sepChr m:val=","/></m:dPr><m:e><m:r><m:t>2</m:t></m:r></m:e><m:e><m:r><m:t>4</m:t></m:r></m:e></m:d></m:e>
                </m:d>
              </m:oMath>
            </m:oMathPara>
          </w:p>
          <w:p><w:r><w:t>a) Determine o domínio, contradomínio e imagem da relação.</w:t></w:r></w:p>
          <w:p><w:r><w:t xml:space="preserve">b) Explique se a relação </w:t></w:r><m:oMath><m:r><m:t>R</m:t></m:r></m:oMath><w:r><w:t xml:space="preserve"> é uma função.</w:t></w:r></w:p>
          <w:p><w:r><w:t>c) Classifique a função como injetora, sobrejetora ou bijetora.</w:t></w:r></w:p>
          <w:p><w:r><w:t xml:space="preserve">d) Determine </w:t></w:r><m:oMath><m:r><m:t>A∩B, A∪B, B−A</m:t></m:r></m:oMath><w:r><w:t xml:space="preserve"> e o número de elementos de </w:t></w:r><m:oMath><m:r><m:t>A×B</m:t></m:r></m:oMath><w:r><w:t>.</w:t></w:r></w:p>
          <w:p><w:r><w:t>Padrão de resposta:</w:t></w:r></w:p>
          <w:p><w:r><w:t>a) Domínio: A = {1, 2, 3, 4}.</w:t></w:r></w:p>
          <w:p><w:r><w:t>Questões objetivas:</w:t></w:r></w:p>
          <w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Questão 1:</w:t></w:r><w:r><w:t xml:space="preserve"> Em uma turma de 40 alunos de TI, quantos conhecem as duas linguagens?</w:t></w:r></w:p>
          <w:p><w:r><w:t>a) 3</w:t></w:r></w:p>
          <w:p><w:r><w:t>b) 7</w:t></w:r></w:p>
          <w:p><w:r><w:t>*c) 9</w:t></w:r></w:p>
          <w:p><w:r><w:t>d) 12</w:t></w:r></w:p>
          <w:p><w:r><w:t>e) 34</w:t></w:r></w:p>
          <w:p><w:r><w:t>Feedback: Conhecem as duas: 9.</w:t></w:r></w:p>
        </w:body>
      </w:document>
    `;

    const JSZipLib = global.JSZip;
    const zip = new JSZipLib();
    zip.file('word/document.xml', docXml);
    const buffer = await zip.generateAsync({ type: 'nodebuffer' });

    const result = await DocxImporter.importDocx(buffer, 1);
    assert.strictEqual(result.title, 'AVALIATIVA 3 – PRESENCIAL');
    assert.strictEqual(result.questions.length, 2);

    // 1. Questão Discursiva com subitens a)-d) NÃO pode virar objetiva
    const q1 = result.questions[0];
    assert.strictEqual(q1.type, 'discursive');
    assert.strictEqual(q1.title, 'Questão 1');
    assert.strictEqual(q1.options.length, 0);
    assert.ok(q1.prompt.includes('Considere os conjuntos:'), 'Enunciado na mesma linha do título deve ser preservado');
    assert.ok(q1.prompt.includes('1, 2, 3, 4'), 'Conjunto A completo deve estar preservado');
    assert.ok(q1.prompt.includes('2, 4, 6, 8'), 'Conjunto B completo deve estar preservado');
    assert.ok(q1.prompt.includes('( 1, 2'), 'Pares ordenados completos devem estar preservados');
    assert.ok(q1.prompt.includes('( 2, 4'), 'Segundo par ordenado deve estar preservado');
    assert.ok(q1.prompt.includes('a) Determine o domínio'));
    assert.ok(q1.prompt.includes('d) Determine'));
    // Fórmula inline R não deve quebrar parágrafo entre "e a relação" e "definida por:"
    assert.ok(/<p>e a relação\s+<span class="qti-math"[^>]*data-display="false"[\s\S]*?<\/span>\s+definida por:<\/p>/.test(q1.prompt), 'Equação inline R deve permanecer no mesmo parágrafo');
    // Cabeçalho "Questões objetivas:" NÃO deve ser engolido pelo Padrão de Resposta da Q1
    assert.ok(!q1.modelAnswer.includes('Questões objetivas'));

    // 2. Questão Objetiva da seção seguinte
    const q2 = result.questions[1];
    assert.strictEqual(q2.type, 'multiple_choice');
    assert.strictEqual(q2.title, 'Questão 1');
    assert.ok(q2.prompt.includes('Em uma turma de 40 alunos de TI'));
    assert.strictEqual(q2.options.length, 5);
    assert.strictEqual(q2.options[2].isCorrect, true);
    assert.strictEqual(q2.options[2].text, '9');
  });

  it('deve importar todas as 20 questões (5 discursivas + 15 objetivas) com equações completas de data/Avaliativa 3 - new.docx', async () => {
    const docxPath = 'data/Avaliativa 3 - new.docx';
    if (!fs.existsSync(docxPath)) return;

    const buffer = fs.readFileSync(docxPath);
    const result = await DocxImporter.importDocx(buffer, 1);

    assert.strictEqual(result.questions.length, 20);
    // 5 primeiras devem ser Discursivas
    for (let i = 0; i < 5; i++) {
      assert.strictEqual(result.questions[i].type, 'discursive', `Questão #${i + 1} deve ser discursiva`);
      assert.strictEqual(result.questions[i].options.length, 0);
      assert.ok(result.questions[i].modelAnswer.length > 0);
    }
    // 15 seguintes devem ser Objetivas com 5 alternativas e gabarito
    for (let i = 5; i < 20; i++) {
      assert.strictEqual(result.questions[i].type, 'multiple_choice', `Questão #${i + 1} deve ser objetiva`);
      assert.strictEqual(result.questions[i].options.length, 5);
      assert.ok(result.questions[i].options.some(o => o.isCorrect));
    }

    // Verifica que os conjuntos da Questão 1 não foram truncados
    const q1 = result.questions[0];
    assert.ok(q1.prompt.includes('1, 2, 3, 4'));
    assert.ok(q1.prompt.includes('2, 4, 6, 8'));
    assert.ok(q1.prompt.includes('( 1, 2'));
    assert.ok(q1.prompt.includes('( 4, 8'));
    assert.ok(q1.prompt.includes('Considere os conjuntos:'));

    // Verifica que expressões matemáticas digitadas como texto comum com símbolos Unicode no Feedback da Objetiva 1 (#6) também foram convertidas em .qti-math
    const q6 = result.questions[5];
    assert.ok(q6.feedback.includes('data-latex="(A \\cap B) \\cup C = \\{2, 4\\} \\cup C = \\{1, 2, 3, 4, 5, 6\\}"'));
    assert.ok(q6.feedback.includes('data-latex="(A - B) \\cap C = \\{1, 3, 5\\} \\cap C = \\{1, 3, 5\\} \\neq \\emptyset"'));
  });

  it('deve converter expressões matemáticas em texto plano com símbolos Unicode (∩, ∪, ∅, ≠, ⊆, Δ) preservando o texto em português', () => {
    const html1 = 'As outras são falsas pois: (A ∩ B) ∪ C = {2, 4} ∪ C = {1, 2, 3, 4, 5, 6};';
    const res1 = DocxImporter.convertPlainMathExpressions(html1);
    assert.ok(res1.startsWith('As outras são falsas pois: <span class="qti-math"'));
    assert.ok(res1.endsWith(';'));
    assert.ok(res1.includes('data-latex="(A \\cap B) \\cup C = \\{2, 4\\} \\cup C = \\{1, 2, 3, 4, 5, 6\\}"'));

    const html2 = '(A − B) ∩ C = {1, 3, 5} ∩ C = {1, 3, 5} ≠ ∅.';
    const res2 = DocxImporter.convertPlainMathExpressions(html2);
    assert.ok(res2.startsWith('<span class="qti-math"'));
    assert.ok(res2.endsWith('.'));
    assert.ok(res2.includes('data-latex="(A - B) \\cap C = \\{1, 3, 5\\} \\cap C = \\{1, 3, 5\\} \\neq \\emptyset"'));

    const html3 = 'III: V(H) ⊆ V(K<sub>4</sub>) e E(H) ⊆ E(K<sub>4</sub>); portanto H é subgrafo.';
    const res3 = DocxImporter.convertPlainMathExpressions(html3);
    assert.ok(res3.includes('data-latex="V(H) \\subseteq V(K_{4})"'));
    assert.ok(res3.includes('data-latex="E(H) \\subseteq E(K_{4})"'));
    assert.ok(res3.includes('; portanto H é subgrafo.'));
  });
});

