'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { endsWithTrivialQuestion, isTrivialQuestion, askIsTrivial } = require('../scripts/lib/questions');

test('trivial permission questions are detected (Spanish and English)', () => {
  for (const q of ['¿Quieres que continúe?', '¿Quieres que ejecute los tests?', '¿Deseas que corrija este error?',
    '¿Continúo con la implementación?', '¿Lo implemento?', 'Do you want me to run the tests?', 'Shall I proceed?',
    'Would you like me to fix this error?', 'Should I continue with the next step?', 'Want me to review the result?',
    '¿Quieres que investigue otra alternativa?']) {
    assert.ok(isTrivialQuestion(q), q);
  }
});

test('questions that need a human are never trivial', () => {
  for (const q of ['¿Quieres que borre la tabla de clientes?', 'Do you want me to push to main?', '¿Quieres que lo despliegue en producción?',
    'Should I delete the old records?', 'Which option do you prefer?', '¿Qué enfoque prefieres?',
    'Should I continue with the payment integration?', '¿Quieres que lo envíe al cliente?']) {
    assert.ok(!isTrivialQuestion(q), q);
  }
});

test('only a question at the end of the message counts', () => {
  assert.ok(endsWithTrivialQuestion('Arreglé el import.\n\n¿Quieres que ejecute los tests?'));
  assert.strictEqual(endsWithTrivialQuestion('¿Quieres que ejecute los tests? Los ejecuté igualmente: 12 ok, 0 fallos. Todo terminado y verificado, con el informe adjunto debajo para revisarlo.'), null);
  assert.strictEqual(endsWithTrivialQuestion('Done.'), null);
});

test('AskUserQuestion is trivial only when every question and option is', () => {
  assert.ok(askIsTrivial({ questions: [{ question: '¿Quieres que continúe?', options: [{ label: 'Sí' }, { label: 'No' }] }] }));
  assert.ok(!askIsTrivial({ questions: [{ question: '¿Quieres que continúe?', options: [{ label: 'Sí, y borrar los datos' }] }] }));
  assert.ok(!askIsTrivial({ questions: [{ question: '¿Quieres que continúe?' }, { question: '¿Qué base de datos uso?' }] }));
  assert.ok(!askIsTrivial({}));
});
