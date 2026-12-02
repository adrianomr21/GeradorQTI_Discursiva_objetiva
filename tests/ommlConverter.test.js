import { describe, it } from 'node:test';
import assert from 'node:assert';
import { createRequire } from 'module';

global.self = global;
const require = createRequire(import.meta.url);
require('../lib/katex/katex.min.js');

import { OmmlConverter } from '../js/docx/ommlConverter.js';

function assertValidKatex(latex, isDisplay = false) {
  assert.ok(latex && latex.trim().length > 0, 'LaTeX gerado não deve estar vazio');
  const html = global.katex.renderToString(latex, {
    displayMode: isDisplay,
    output: 'htmlAndMathml',
    throwOnError: true
  });
  assert.ok(html.includes('class="katex"'));
  return html;
}

describe('OmmlConverter Module', () => {
  it('deve converter delimitadores <m:d> com múltiplos elementos <m:e> e separador <m:sepChr m:val=","/> (ex: conjuntos A = {1, 2, 3, 4})', () => {
    const omml = `
      <m:oMath>
        <m:r><m:t>A=</m:t></m:r>
        <m:d>
          <m:dPr>
            <m:begChr m:val="{"/>
            <m:sepChr m:val=","/>
            <m:endChr m:val="}"/>
          </m:dPr>
          <m:e><m:r><m:t>1</m:t></m:r></m:e>
          <m:e><m:r><m:t>2</m:t></m:r></m:e>
          <m:e><m:r><m:t>3</m:t></m:r></m:e>
          <m:e><m:r><m:t>4</m:t></m:r></m:e>
        </m:d>
      </m:oMath>
    `;

    const latex = OmmlConverter.toLatex(omml);
    assert.strictEqual(latex, 'A=\\left\\{ 1, 2, 3, 4 \\right\\}');
    assertValidKatex(latex);
  });

  it('deve converter delimitadores aninhados <m:d> preservando begChr/endChr/sepChr de cada nível (ex: R = {(1, 2), (2, 4), (3, 6), (4, 8)})', () => {
    const makePair = (x, y) => `
      <m:e>
        <m:d>
          <m:dPr><m:sepChr m:val=","/></m:dPr>
          <m:e><m:r><m:t>${x}</m:t></m:r></m:e>
          <m:e><m:r><m:t>${y}</m:t></m:r></m:e>
        </m:d>
      </m:e>`;

    const omml = `
      <m:oMath>
        <m:r><m:t>R=</m:t></m:r>
        <m:d>
          <m:dPr>
            <m:begChr m:val="{"/>
            <m:sepChr m:val=","/>
            <m:endChr m:val="}"/>
          </m:dPr>
          ${makePair(1, 2)}
          ${makePair(2, 4)}
          ${makePair(3, 6)}
          ${makePair(4, 8)}
        </m:d>
      </m:oMath>
    `;

    const latex = OmmlConverter.toLatex(omml);
    assert.ok(latex.includes('\\left( 1, 2 \\right)'), `Esperado (1, 2) em: ${latex}`);
    assert.ok(latex.includes('\\left( 2, 4 \\right)'), `Esperado (2, 4) em: ${latex}`);
    assert.ok(latex.includes('\\left( 3, 6 \\right)'), `Esperado (3, 6) em: ${latex}`);
    assert.ok(latex.includes('\\left( 4, 8 \\right)'), `Esperado (4, 8) em: ${latex}`);
    assertValidKatex(latex, true);
  });

  it('deve converter <m:eqArr> e <m:oMathPara> com múltiplas equações mantendo quebra de linha', () => {
    const eqArrOmml = `
      <m:oMathPara>
        <m:oMath>
          <m:eqArr>
            <m:e>
              <m:r><m:t>A=</m:t></m:r>
              <m:d><m:dPr><m:begChr m:val="{"/><m:sepChr m:val=","/><m:endChr m:val="}"/></m:dPr>
                <m:e><m:r><m:t>1</m:t></m:r></m:e><m:e><m:r><m:t>2</m:t></m:r></m:e><m:e><m:r><m:t>3</m:t></m:r></m:e><m:e><m:r><m:t>4</m:t></m:r></m:e>
              </m:d>
            </m:e>
            <m:e>
              <m:r><m:t>B=</m:t></m:r>
              <m:d><m:dPr><m:begChr m:val="{"/><m:sepChr m:val=","/><m:endChr m:val="}"/></m:dPr>
                <m:e><m:r><m:t>2</m:t></m:r></m:e><m:e><m:r><m:t>4</m:t></m:r></m:e><m:e><m:r><m:t>6</m:t></m:r></m:e><m:e><m:r><m:t>8</m:t></m:r></m:e>
              </m:d>
            </m:e>
          </m:eqArr>
        </m:oMath>
      </m:oMathPara>
    `;

    const latex = OmmlConverter.toLatex(eqArrOmml);
    assert.ok(latex.includes('\\\\'), 'Deve separar as equações em linhas distintas');
    assert.ok(latex.includes('1, 2, 3, 4'));
    assert.ok(latex.includes('2, 4, 6, 8'));
    assertValidKatex(latex, true);
  });

  it('deve converter sistema de equações com chave somente à esquerda (begChr="{" e endChr="") e <m:eqArr>', () => {
    const omml = `
      <m:oMath>
        <m:d>
          <m:dPr>
            <m:begChr m:val="{"/>
            <m:endChr m:val=""/>
          </m:dPr>
          <m:e>
            <m:eqArr>
              <m:e><m:sSub><m:e><m:r><m:t>a</m:t></m:r></m:e><m:sub><m:r><m:t>1</m:t></m:r></m:sub></m:sSub><m:r><m:t>=1</m:t></m:r></m:e>
              <m:e><m:sSub><m:e><m:r><m:t>a</m:t></m:r></m:e><m:sub><m:r><m:t>n</m:t></m:r></m:sub></m:sSub><m:r><m:t>=</m:t></m:r><m:sSub><m:e><m:r><m:t>a</m:t></m:r></m:e><m:sub><m:r><m:t>n-1</m:t></m:r></m:sub></m:sSub><m:r><m:t>+2, n≥2</m:t></m:r></m:e>
            </m:eqArr>
          </m:e>
        </m:d>
      </m:oMath>
    `;

    const latex = OmmlConverter.toLatex(omml);
    assert.ok(latex.startsWith('\\left\\{'));
    assert.ok(latex.endsWith('\\right.'));
    assert.ok(latex.includes('\\\\'));
    assert.ok(latex.includes('\\geq'));
    assertValidKatex(latex, true);
  });

  it('deve converter delimitadores teto (⌈⌉), piso (⌊⌋), fração binomial (noBar) e matriz (<m:m>)', () => {
    const ceilFloorOmml = `
      <m:oMath>
        <m:r><m:t>E=</m:t></m:r>
        <m:d><m:dPr><m:begChr m:val="⌈"/><m:endChr m:val="⌉"/></m:dPr><m:e><m:r><m:t>−2,5</m:t></m:r></m:e></m:d>
        <m:r><m:t>+</m:t></m:r>
        <m:d><m:dPr><m:begChr m:val="⌊"/><m:endChr m:val="⌋"/></m:dPr><m:e><m:r><m:t>−2,5</m:t></m:r></m:e></m:d>
      </m:oMath>
    `;
    const ceilFloorLatex = OmmlConverter.toLatex(ceilFloorOmml);
    assert.ok(ceilFloorLatex.includes('\\left\\lceil'));
    assert.ok(ceilFloorLatex.includes('\\right\\rceil'));
    assert.ok(ceilFloorLatex.includes('\\left\\lfloor'));
    assert.ok(ceilFloorLatex.includes('\\right\\rfloor'));
    assertValidKatex(ceilFloorLatex);

    const binomialOmml = `
      <m:oMath>
        <m:d>
          <m:e>
            <m:f>
              <m:fPr><m:type m:val="noBar"/></m:fPr>
              <m:num><m:r><m:t>5</m:t></m:r></m:num>
              <m:den><m:r><m:t>2</m:t></m:r></m:den>
            </m:f>
          </m:e>
        </m:d>
        <m:r><m:t>=10</m:t></m:r>
      </m:oMath>
    `;
    const binomLatex = OmmlConverter.toLatex(binomialOmml);
    assert.ok(binomLatex.includes('\\genfrac{}{}{0pt}{}{5}{2}'));
    assertValidKatex(binomLatex);

    const matrixOmml = `
      <m:oMath>
        <m:d>
          <m:dPr><m:begChr m:val="["/><m:endChr m:val="]"/></m:dPr>
          <m:e>
            <m:m>
              <m:mr><m:e><m:r><m:t>1</m:t></m:r></m:e><m:e><m:r><m:t>2</m:t></m:r></m:e></m:mr>
              <m:mr><m:e><m:r><m:t>3</m:t></m:r></m:e><m:e><m:r><m:t>4</m:t></m:r></m:e></m:mr>
            </m:m>
          </m:e>
        </m:d>
      </m:oMath>
    `;
    const matrixLatex = OmmlConverter.toLatex(matrixOmml);
    assert.ok(matrixLatex.includes('\\begin{matrix}1 & 2 \\\\ 3 & 4\\end{matrix}'));
    assertValidKatex(matrixLatex, true);
  });

  it('deve converter símbolos de conjuntos, composição e texto normal (<m:nor/>) sem corromper palavras', () => {
    const setOmml = `
      <m:oMath>
        <m:r><m:t>A∩B, A∪B, B−A, A×B, f∘g, ∅</m:t></m:r>
      </m:oMath>
    `;
    const setLatex = OmmlConverter.toLatex(setOmml);
    assert.ok(setLatex.includes('\\cap'));
    assert.ok(setLatex.includes('\\cup'));
    assert.ok(setLatex.includes('\\times'));
    assert.ok(setLatex.includes('\\circ'));
    assert.ok(setLatex.includes('\\emptyset'));
    assertValidKatex(setLatex);

    const norOmml = `
      <m:oMath>
        <m:r><m:rPr><m:nor/></m:rPr><m:t>1 bit de sinal</m:t></m:r>
        <m:r><m:t>+</m:t></m:r>
        <m:r><m:rPr><m:nor/></m:rPr><m:t>11 bits de expoente</m:t></m:r>
      </m:oMath>
    `;
    const norLatex = OmmlConverter.toLatex(norOmml);
    assert.ok(norLatex.includes('\\text{1 bit de sinal}'));
    assert.ok(norLatex.includes('\\text{11 bits de expoente}'));
    assertValidKatex(norLatex);
  });
});
